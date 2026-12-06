import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AppError } from '@shared/types/result'
import {
  assertInsideRoot,
  assertRelPath,
  isInsideRoot,
  isRelUnder,
  joinRel,
  normalizeRel,
  relBasename,
  relDirname,
  relativeToRoot,
  resolveInRoot
} from '@main/fs/pathGuard'

/** 捕获 AppError 并返回 error.code */
function codeOf(fn: () => unknown): string {
  try {
    fn()
    return 'NO_ERROR'
  } catch (e) {
    if (e instanceof AppError) return e.code
    throw e
  }
}

describe('normalizeRel', () => {
  it('反斜杠转正斜杠、折叠斜杠、去首尾斜杠', () => {
    expect(normalizeRel('01-合同\\附件\\报价.xlsx')).toBe('01-合同/附件/报价.xlsx')
    expect(normalizeRel('/a//b///c/')).toBe('a/b/c')
    expect(normalizeRel('./a/b')).toBe('a/b')
    expect(normalizeRel('')).toBe('')
  })
})

describe('assertRelPath（≥15 例边界）', () => {
  it('拒绝盘符绝对路径', () => {
    expect(codeOf(() => assertRelPath('C:\\项目\\合同.pdf'))).toBe('E_PATH_INVALID')
    expect(codeOf(() => assertRelPath('d:/项目'))).toBe('E_PATH_INVALID')
  })

  it('拒绝 POSIX 绝对路径', () => {
    expect(codeOf(() => assertRelPath('/etc/passwd'))).toBe('E_PATH_INVALID')
  })

  it('拒绝 UNC 路径', () => {
    expect(codeOf(() => assertRelPath('\\\\server\\share\\x'))).toBe('E_PATH_INVALID')
  })

  it('拒绝上跳片段', () => {
    expect(codeOf(() => assertRelPath('a/../b'))).toBe('E_PATH_INVALID')
    expect(codeOf(() => assertRelPath('..'))).toBe('E_PATH_INVALID')
    expect(codeOf(() => assertRelPath('01-合同/../../x'))).toBe('E_PATH_INVALID')
  })

  it('拒绝 NUL 字符', () => {
    expect(codeOf(() => assertRelPath('a\u0000b'))).toBe('E_PATH_INVALID')
  })

  it('接受普通相对路径', () => {
    expect(assertRelPath('01-合同/附件/报价单.xlsx')).toBe('01-合同/附件/报价单.xlsx')
    expect(assertRelPath('合同.pdf')).toBe('合同.pdf')
    expect(assertRelPath('')).toBe('')
    expect(assertRelPath('a\\b\\c.txt')).toBe('a/b/c.txt')
    expect(assertRelPath('./a/b')).toBe('a/b')
    expect(assertRelPath('a//b')).toBe('a/b')
  })
})

describe('isInsideRoot', () => {
  const root = 'D:\\ProjectM\\projects\\P001'
  it('根本身与子路径在根内', () => {
    expect(isInsideRoot(root, root)).toBe(true)
    expect(isInsideRoot(root, join(root, '01-合同', '合同.pdf'))).toBe(true)
  })

  it('大小写不敏感', () => {
    expect(isInsideRoot(root, 'd:\\projectm\\PROJECTS\\p001\\a.txt')).toBe(true)
  })

  it('同名前缀的兄弟目录不算在根内', () => {
    expect(isInsideRoot(root, 'D:\\ProjectM\\projects\\P0011\\a.txt')).toBe(false)
  })

  it('上级目录与其它盘不在根内', () => {
    expect(isInsideRoot(root, 'D:\\ProjectM\\projects')).toBe(false)
    expect(isInsideRoot(root, 'C:\\Windows\\System32')).toBe(false)
    expect(isInsideRoot('', root)).toBe(false)
  })
})

describe('assertInsideRoot', () => {
  let base = ''
  let root = ''
  let outside = ''

  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), 'projectm-guard-'))
    root = join(base, '项目根目录')
    outside = join(base, '外部目录')
    mkdirSync(root, { recursive: true })
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, '敏感.txt'), 'x', 'utf8')
    writeFileSync(join(root, '正常.txt'), 'x', 'utf8')
  })

  afterAll(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('根目录未设置时报 E_STATE_INVALID', () => {
    expect(codeOf(() => assertInsideRoot('', join(root, 'a.txt')))).toBe('E_STATE_INVALID')
  })

  it('空路径与 NUL 报 E_PATH_INVALID', () => {
    expect(codeOf(() => assertInsideRoot(root, ''))).toBe('E_PATH_INVALID')
    expect(codeOf(() => assertInsideRoot(root, join(root, 'a\u0000b')))).toBe('E_PATH_INVALID')
  })

  it('越界路径报 E_PATH_OUTSIDE_ROOT', () => {
    expect(codeOf(() => assertInsideRoot(root, join(outside, '敏感.txt')))).toBe('E_PATH_OUTSIDE_ROOT')
    expect(codeOf(() => assertInsideRoot(root, 'C:\\Windows\\notepad.exe'))).toBe('E_PATH_OUTSIDE_ROOT')
  })

  it('根内路径返回 resolve 后的绝对路径', () => {
    const target = join(root, '01-合同', '新文件.pdf')
    expect(assertInsideRoot(root, target)).toBe(target)
  })

  it('符号链接（junction）逃逸根目录时报错', () => {
    const link = join(root, '逃逸链接')
    try {
      symlinkSync(outside, link, 'junction')
    } catch {
      // 无权限创建链接时跳过（不影响其它断言）
      return
    }
    expect(codeOf(() => assertInsideRoot(root, join(link, '敏感.txt')))).toBe('E_PATH_OUTSIDE_ROOT')
  })
})

describe('resolveInRoot / relativeToRoot', () => {
  let base = ''
  let root = ''

  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), 'projectm-rel-'))
    root = join(base, '项目')
    mkdirSync(join(root, '01-合同'), { recursive: true })
  })

  afterAll(() => {
    rmSync(base, { recursive: true, force: true })
  })

  it('相对路径转绝对路径', () => {
    expect(resolveInRoot(root, '01-合同/合同.pdf')).toBe(join(root, '01-合同', '合同.pdf'))
  })

  it('空相对路径返回根目录', () => {
    expect(resolveInRoot(root, '')).toBe(root)
  })

  it('相对路径含 .. 时抛 E_PATH_INVALID', () => {
    expect(codeOf(() => resolveInRoot(root, '../x'))).toBe('E_PATH_INVALID')
  })

  it('绝对路径转项目相对路径（正斜杠）', () => {
    expect(relativeToRoot(root, join(root, '01-合同', 'a.pdf'))).toBe('01-合同/a.pdf')
  })

  it('根目录自身转相对路径得到空串', () => {
    expect(relativeToRoot(root, root)).toBe('')
  })
})

describe('joinRel / relDirname / relBasename / isRelUnder', () => {
  it('拼接相对路径并忽略空片段', () => {
    expect(joinRel('01-合同', null, '', '附件', '报价单.xlsx')).toBe('01-合同/附件/报价单.xlsx')
    expect(joinRel('', 'a')).toBe('a')
    expect(joinRel()).toBe('')
  })

  it('取父目录与文件名', () => {
    expect(relDirname('01-合同/附件/a.pdf')).toBe('01-合同/附件')
    expect(relDirname('a.pdf')).toBe('')
    expect(relBasename('01-合同/附件/a.pdf')).toBe('a.pdf')
    expect(relBasename('')).toBe('')
  })

  it('判断路径归属（大小写不敏感）', () => {
    expect(isRelUnder('01-合同/附件/a.pdf', '01-合同')).toBe(true)
    expect(isRelUnder('01-合同/附件/a.pdf', '01-合同/附件')).toBe(true)
    expect(isRelUnder('01-合同/附件/a.pdf', '02-设计')).toBe(false)
    expect(isRelUnder('01-合同x', '01-合同')).toBe(false)
    expect(isRelUnder('任何/东西', '')).toBe(true)
  })
})
