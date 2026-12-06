import { describe, expect, it } from 'vitest'
import { baseNameOf, extOf, includesKeyword, normalizeText, splitKeywords, truncate } from '@shared/utils/text'
import { SEARCH_MAX_KEYWORDS } from '@shared/constants'

describe('normalizeText / splitKeywords', () => {
  it('NFKC 归一化并折叠空白', () => {
    expect(normalizeText('  项目   计划  ')).toBe('项目 计划')
    expect(normalizeText('ＡＢＣ')).toBe('ABC')
    expect(normalizeText('  ')).toBe('')
  })

  it('关键词切分、小写、去重、限量', () => {
    expect(splitKeywords('  合同  附件 合同 ')).toEqual(['合同', '附件'])
    expect(splitKeywords('PDF Report')).toEqual(['pdf', 'report'])
    expect(splitKeywords('')).toEqual([])
    const many = splitKeywords('a b c d e f g h')
    expect(many).toHaveLength(SEARCH_MAX_KEYWORDS)
    expect(many).toEqual(['a', 'b', 'c', 'd', 'e'])
  })
})

describe('baseNameOf（版本分组）', () => {
  it('去掉扩展名', () => {
    expect(baseNameOf('合同.pdf')).toBe('合同')
    expect(baseNameOf('无扩展名')).toBe('无扩展名')
  })

  it('剥离 _v2 / v2 / 日期后缀 / (1)', () => {
    expect(baseNameOf('合同_v2.pdf')).toBe('合同')
    expect(baseNameOf('合同v2.pdf')).toBe('合同')
    expect(baseNameOf('合同_v2_20260101.pdf')).toBe('合同')
    expect(baseNameOf('合同(1).pdf')).toBe('合同')
    expect(baseNameOf('合同_20260101.pdf')).toBe('合同')
  })

  it('不含版本后缀时原样保留', () => {
    expect(baseNameOf('2026年度总结.docx')).toBe('2026年度总结')
    expect(baseNameOf('版本说明v2.1.pdf')).toBe('版本说明v2.1')
  })
})

describe('extOf / truncate / includesKeyword', () => {
  it('取小写扩展名', () => {
    expect(extOf('合同.PDF')).toBe('pdf')
    expect(extOf('.gitignore')).toBe('')
    expect(extOf('无扩展名')).toBe('')
    expect(extOf('结尾点.')).toBe('')
  })

  it('截断加省略号', () => {
    expect(truncate('短文本')).toBe('短文本')
    const out = truncate('a'.repeat(80), 10)
    expect(out).toHaveLength(10)
    expect(out.endsWith('…')).toBe(true)
  })

  it('包含判断不区分大小写', () => {
    expect(includesKeyword('Contract PDF', 'pdf')).toBe(true)
    expect(includesKeyword('合同附件', '合同')).toBe(true)
    expect(includesKeyword(null, 'x')).toBe(false)
    expect(includesKeyword('abc', 'z')).toBe(false)
  })
})
