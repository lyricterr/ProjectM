import { describe, expect, it } from 'vitest'
import {
  MAX_NAME_LENGTH,
  nextCopyName,
  nextVersionName,
  sanitizeName,
  splitRelPath,
  stripExt,
  truncateName
} from '@main/fs/sanitize'

describe('sanitizeName', () => {
  it('把 Windows 非法字符替换为下划线', () => {
    expect(sanitizeName('合同/附件:2026*最终?.pdf')).toBe('合同_附件_2026_最终_.pdf')
    expect(sanitizeName('a\\b<c>d|e"f')).toBe('a_b_c_d_e_f')
  })

  it('控制字符替换为下划线（按 04 §5.2）', () => {
    expect(sanitizeName('报\u0000告\u001f.pdf')).toBe('报_告_.pdf')
    expect(sanitizeName('a\u007fb')).toBe('a_b')
  })

  it('折叠空白并去掉首尾空格与点', () => {
    expect(sanitizeName('  项目   计划.  ')).toBe('项目 计划')
    expect(sanitizeName('...')).toBe('未命名')
    expect(sanitizeName('   ')).toBe('未命名')
    expect(sanitizeName('')).toBe('未命名')
  })

  it('自定义兜底名', () => {
    expect(sanitizeName('', '新建文件夹')).toBe('新建文件夹')
  })

  it('规避 Windows 设备名（追加下划线）', () => {
    expect(sanitizeName('CON')).toBe('CON_')
    expect(sanitizeName('con.txt')).toBe('con.txt_')
    expect(sanitizeName('NUL')).toBe('NUL_')
    expect(sanitizeName('COM1')).toBe('COM1_')
    expect(sanitizeName('LPT9.docx')).toBe('LPT9.docx_')
    // 非设备名不受影响
    expect(sanitizeName('CONTENT.txt')).toBe('CONTENT.txt')
  })

  it('超长名称按码点截断且保留扩展名', () => {
    const long = '项目'.repeat(80) + '.pdf'
    const out = sanitizeName(long)
    expect(out.length).toBeLessThanOrEqual(MAX_NAME_LENGTH)
    expect(out.endsWith('.pdf')).toBe(true)
  })

  it('保留中文与常见符号', () => {
    expect(sanitizeName('竣工验收报告（终版）.docx')).toBe('竣工验收报告（终版）.docx')
    expect(sanitizeName('报价单-v2 & 附件 #1.xlsx')).toBe('报价单-v2 & 附件 #1.xlsx')
  })
})

describe('truncateName', () => {
  it('不超长时原样返回', () => {
    expect(truncateName('短名称.pdf')).toBe('短名称.pdf')
  })

  it('超长时保留扩展名', () => {
    const out = truncateName('a'.repeat(150) + '.docx', 100)
    expect(out.length).toBeLessThanOrEqual(100)
    expect(out.endsWith('.docx')).toBe(true)
  })

  it('扩展名过长时不保留', () => {
    const out = truncateName('x'.repeat(120) + '.' + 'y'.repeat(20), 100)
    expect(out.length).toBeLessThanOrEqual(100)
  })
})

describe('nextVersionName / nextCopyName', () => {
  it('生成 _v2 版本名', () => {
    const existing = new Set<string>(['合同.pdf'])
    expect(nextVersionName('合同.pdf', (n) => existing.has(n))).toBe('合同_v2.pdf')
  })

  it('已有 _v2 时递增到 _v3', () => {
    const existing = new Set<string>(['合同.pdf', '合同_v2.pdf'])
    expect(nextVersionName('合同.pdf', (n) => existing.has(n))).toBe('合同_v3.pdf')
  })

  it('无扩展名时直接加后缀', () => {
    expect(nextVersionName('文件夹', () => false)).toBe('文件夹_v2')
  })

  it('复制名从 (1) 开始', () => {
    const existing = new Set<string>(['合同.pdf'])
    expect(nextCopyName('合同.pdf', (n) => existing.has(n))).toBe('合同(1).pdf')
  })

  it('复制名冲突时递增', () => {
    const existing = new Set<string>(['合同.pdf', '合同(1).pdf', '合同(2).pdf'])
    expect(nextCopyName('合同.pdf', (n) => existing.has(n))).toBe('合同(3).pdf')
  })
})

describe('stripExt / splitRelPath', () => {
  it('去掉扩展名', () => {
    expect(stripExt('报告.docx')).toBe('报告')
    expect(stripExt('无扩展名')).toBe('无扩展名')
    expect(stripExt('.gitignore')).toBe('.gitignore')
  })

  it('拆分相对路径', () => {
    expect(splitRelPath('01-合同/附件/报价单.xlsx')).toEqual({
      dir: '01-合同/附件',
      name: '报价单.xlsx',
      ext: 'xlsx',
      base: '报价单'
    })
    expect(splitRelPath('根文件.pdf')).toEqual({ dir: '', name: '根文件.pdf', ext: 'pdf', base: '根文件' })
  })
})
