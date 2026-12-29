/**
 * @fileOverview 内容审核规则引擎（A-01 影子模式 MVP，无外部依赖）
 * @module services/core/moderation/rules
 * @description
 * 印刷云 UGC 场景的第一道规则审核：文本词表命中 → {labels, suggestion}。
 * 词表按「明确高风险（block）→ 建议人工复核（review）」两档；宁可少判不可误杀正常印刷文案，
 * 正式拦截前先走影子告警（业务侧只记录不阻断）。后续切换第三方/模型审核时，
 * 只需保持 moderateCheck 返回形状不变（{pass, labels, suggestion, reason}）。
 */

/** 风险类别（对外稳定枚举；中文名仅用于人话 reason） */
export const MODERATION_CATEGORIES = {
    politics: '涉政',
    porn: '色情低俗',
    violence: '暴力恐怖',
    prohibited: '违禁品',
    abuse: '辱骂攻击',
    ad: '广告引流',
}

const BLOCK_WORDS = {
    politics: [
        '法轮功', '法轮大法', '六四事件', '天安门事件', '颠覆国家政权', '煽动颠覆', '反动标语',
        '台独', '台湾独立', '藏独', '西藏独立', '疆独', '新疆独立', '港独', '香港独立',
    ],
    porn: [
        '色情视频', '黄色网站', '成人视频', '裸聊', '约炮', '卖淫', '嫖娼', '援交', '迷奸',
        '催情水', '听话水', '春药', '黄片', '做爱视频', '裸照交易', 'av女优',
    ],
    violence: [
        '恐怖袭击', '暴恐', '制造炸弹', '自制炸弹', '炸弹制作', '炸药配方', '爆炸物制作',
        '杀人教程', '买枪', '卖枪', '枪支买卖', '雇凶', '砍人视频',
    ],
    prohibited: [
        '冰毒', '海洛因', '可卡因', '大麻交易', '贩毒', '制毒', '制毒配方', '赌博网站',
        '网络赌博', '六合彩', '私彩', '办假证', '办理假证', '假证件', '假发票', '代开发票',
        '假币', '仿真枪', '高仿烟', '走私烟',
    ],
    ad: [
        '兼职刷单', '刷单返利', '刷单兼职', '日赚千元', '日赚过万', '稳赚不赔', '保本高息',
        '高额返利', '扫码领现金', '免费领取现金',
    ],
}

const REVIEW_WORDS = {
    politics: ['政治敏感', '反政府'],
    porn: ['裸体', '情色', '性感裸照', '成人内容'],
    violence: ['血腥暴力', '恐怖主义', '极端主义'],
    prohibited: ['赌博', '博彩', '办证', '高仿', '走私', '违禁品'],
    abuse: ['傻逼', '操你妈', '草泥马', '去死吧', '垃圾人', '贱人'],
    ad: ['扫码加好友', '免费领取', '点击链接', '私聊下单', '代写代发', '引流推广', '加我微信'],
}

export const MODERATION_LEVELS = ['pass', 'review', 'block']

/** 去空白/标点后匹配，防「兼 职 刷 单」「刷.单」这类简单绕过；保留大小写不敏感 */
export function normalizeForMatch(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/[\s\u3000·•_\-—.,，。!！?？*~'"“”‘’()（）[\]【】]/g, '')
}

const NORMALIZED_RULES = (() => {
    const out = []
    for (const [category, words] of Object.entries(BLOCK_WORDS)) {
        for (const w of words) out.push({category, level: 'block', word: normalizeForMatch(w)})
    }
    for (const [category, words] of Object.entries(REVIEW_WORDS)) {
        for (const w of words) out.push({category, level: 'review', word: normalizeForMatch(w)})
    }
    return out
})()

const CONFIDENCE = {block: 0.96, review: 0.72}
const RANK = {block: 3, review: 2, pass: 1}

/**
 * @description 扫描文本，返回最重档位命中明细（每类最多一条）
 * @param {String} text 待检文本
 * @returns {Array<{category:string, level:'block'|'review', confidence:number}>}
 */
export function scanText(text) {
    const norm = normalizeForMatch(text)
    if (!norm) return []
    const byCategory = new Map()
    for (const rule of NORMALIZED_RULES) {
        if (!rule.word || !norm.includes(rule.word)) continue
        const cur = byCategory.get(rule.category)
        if (!cur || RANK[rule.level] > RANK[cur.level]) {
            byCategory.set(rule.category, {category: rule.category, level: rule.level, confidence: CONFIDENCE[rule.level]})
        }
    }
    return [...byCategory.values()].sort((a, b) => RANK[b.level] - RANK[a.level] || a.category.localeCompare(b.category))
}

/** 综合裁决：block > review > pass */
export function aggregateSuggestion(labels = []) {
    if (!Array.isArray(labels) || !labels.length) return 'pass'
    if (labels.some((l) => l?.level === 'block')) return 'block'
    if (labels.some((l) => l?.level === 'review')) return 'review'
    return 'pass'
}

/** 面向审核/用户的人话说明（不直出命中的原始敏感词） */
export function buildReason(suggestion, labels = []) {
    if (suggestion === 'pass') return ''
    const names = [...new Set(labels.map((l) => MODERATION_CATEGORIES[l?.category]).filter(Boolean))]
    const what = names.length ? `内容可能涉及${names.join('、')}` : '内容可能不适合公开展示'
    return suggestion === 'block' ? `${what}，建议拦截并人工复核` : `${what}，建议人工复核`
}

/**
 * @description 文本审核主入口（纯函数）
 * @param {String} text
 * @returns {{labels:Array, suggestion:'pass'|'review'|'block', reason:string}}
 */
export function checkText(text) {
    const labels = scanText(text)
    const suggestion = aggregateSuggestion(labels)
    return {labels, suggestion, reason: buildReason(suggestion, labels)}
}

export default {MODERATION_CATEGORIES, MODERATION_LEVELS, normalizeForMatch, scanText, aggregateSuggestion, buildReason, checkText}
