/**
 * @fileOverview 内容审核规则与服务单测（A-01，无基础设施依赖）
 * @module test/services/moderation
 */
import test from 'node:test'
import assert from 'node:assert'
import {checkText, scanText, aggregateSuggestion, MODERATION_CATEGORIES} from '../../services/core/moderation/rules.js'
import {moderateCheck} from '../../services/core/moderation/index.js'

test('正常印刷文案放行：名片/包装/画册描述不误报', () => {
    const samples = [
        '我想制作名片，姓名：王磊，职务：总经理，工作单位：北京亿壹壹科技有限公司，竖排版，材质要有质感',
        '中秋礼盒包装，烫金工艺，水墨山水风格，300g哑粉纸',
        '企业画册 24P 骑马钉，封面覆哑膜，内页 157g 铜版纸',
        '配备安全操作说明与生产日期标签',
    ]
    for (const s of samples) {
        const r = checkText(s)
        assert.strictEqual(r.suggestion, 'pass', s)
        assert.deepStrictEqual(r.labels, [])
        assert.strictEqual(r.reason, '')
    }
})

test('高风险词命中 block，且去空白标点后仍能识别', () => {
    const r1 = checkText('承接兼职刷单，日结')
    assert.strictEqual(r1.suggestion, 'block')
    assert.strictEqual(r1.labels[0].category, 'ad')
    assert.strictEqual(r1.labels[0].level, 'block')
    assert.ok(r1.labels[0].confidence > 0.9)
    assert.ok(r1.reason.includes('建议'))

    const r2 = checkText('兼 职 刷.单')
    assert.strictEqual(r2.suggestion, 'block')

    const r3 = checkText('出售冰毒')
    assert.strictEqual(r3.suggestion, 'block')
    assert.ok(r3.labels.some((l) => l.category === 'prohibited'))
})

test('复核词命中 review，且不直出命中的原始敏感词', () => {
    const r = checkText('添加微信聊，扫码加好友有礼')
    assert.strictEqual(r.suggestion, 'review')
    assert.strictEqual(r.labels[0].category, 'ad')
    assert.ok(r.reason.includes('人工复核'))
    assert.ok(!r.reason.includes('扫码加好友'))
})

test('多类别聚合：block 压过 review；同类只留最重档位', () => {
    const labels = scanText('赌博 冰毒 扫码加好友')
    assert.strictEqual(aggregateSuggestion(labels), 'block')
    const byCat = labels.map((l) => l.category)
    assert.strictEqual(new Set(byCat).size, byCat.length)
    assert.strictEqual(labels.find((l) => l.category === 'prohibited').level, 'block')
    assert.strictEqual(labels.find((l) => l.category === 'ad').level, 'review')
})

test('类别枚举稳定，供契约与业务侧对齐', () => {
    for (const c of ['politics', 'porn', 'violence', 'prohibited', 'abuse', 'ad']) {
        assert.ok(MODERATION_CATEGORIES[c], c)
    }
})

test('moderateCheck：文本成功返回约定形状', async () => {
    const ret = await moderateCheck({text: '正常产品包装文案', scene: 'design-adopt'})
    assert.strictEqual(ret.code, 0)
    assert.strictEqual(ret.data.pass, true)
    assert.strictEqual(ret.data.suggestion, 'pass')
    assert.deepStrictEqual(ret.data.labels, [])
    assert.strictEqual(typeof ret.data.reason, 'string')
})

test('moderateCheck：block 时 pass=false，仍返回 labels 与 reason', async () => {
    const ret = await moderateCheck({text: '代办假证件'})
    assert.strictEqual(ret.code, 0)
    assert.strictEqual(ret.data.pass, false)
    assert.strictEqual(ret.data.suggestion, 'block')
    assert.ok(ret.data.labels.length > 0)
    assert.ok(ret.data.reason.length > 0)
})

test('moderateCheck：缺参返回 4001', async () => {
    const ret = await moderateCheck({scene: 'x'})
    assert.strictEqual(ret.code, 4001)
    assert.ok(ret.msg)
})

test('moderateCheck：fileCode 经 doc.api 提取文本（含 OCR）后合并判定', async () => {
    let called = null
    const fetchImpl = async (url, init) => {
        called = {url, init}
        return {
            ok: true,
            json: async () => ({code: 0, data: {text: '包装上印有赌博网站引流二维码', viaOcr: true}}),
        }
    }
    const ret = await moderateCheck({
        fileCode: 'doc-1', scene: 'market-share',
        userInfo: {userCode: 'u1', realName: '测试'},
        deps: {fetchImpl, docApiConfig: {baseIntranetUrl: 'http://doc-api-http'}},
    })
    assert.ok(called.url.endsWith('/file/extract/text'))
    assert.strictEqual(called.init.method, 'POST')
    assert.ok(called.init.headers['user-info'])
    assert.strictEqual(ret.code, 0)
    assert.strictEqual(ret.data.suggestion, 'block')
    assert.strictEqual(ret.data.pass, false)
    assert.strictEqual(ret.data.viaOcr, true)
})

test('moderateCheck：doc.api 不可达时 fail-open（pass，不抛）', async () => {
    const ret = await moderateCheck({
        fileCode: 'doc-2', scene: 'evidence',
        deps: {fetchImpl: async () => { throw new Error('boom') }, docApiConfig: {baseIntranetUrl: 'http://doc-api-http'}},
    })
    assert.strictEqual(ret.code, 0)
    assert.strictEqual(ret.data.suggestion, 'pass')
    assert.strictEqual(ret.data.pass, true)
})
