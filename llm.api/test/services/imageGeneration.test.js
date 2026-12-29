/**
 * 文生图服务单测：入参闸（不打下游）+ image 族配置存在性 + 路由注册形状
 */
import assert from 'node:assert/strict'
import {test} from 'node:test'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {relayModels} from '../../conf/llmModel.js'
import {generateImage} from '../../services/core/imageGeneration.js'

const here = path.dirname(fileURLToPath(import.meta.url))

test('入参闸：空/超长/非法尺寸都被拒且不下游', async () => {
    const r1 = await generateImage({prompt: '   '}, {})
    assert.equal(r1.code, 4001)
    const r2 = await generateImage({prompt: 'x'.repeat(4001)}, {})
    assert.equal(r2.code, 4001)
    assert.match(r2.msg, /过长/)
    const r3 = await generateImage({prompt: 'ok', size: '31x7'}, {})
    assert.equal(r3.code, 4001)
    assert.match(r3.msg, /尺寸不在支持列表/)
})

test('trace 缺省不崩（非 chat 链路无会话轮可导，500 回归哨——网关实锤 traceHeaders 空参崩教训）', async () => {
    // 真触达：cfg 给假出口（端口 9 必挂）→ 流程必须走过 trace 行；修复前空参在这行崩 TypeError（500），修复后落上游失败信封
    globalThis.llm = {config: {models: {relay_image_flash: {baseURL: 'http://127.0.0.1:9/v1', apiKey: 'x', model: 'image-flash'}}}, logger: {warn: () => {}}}
    const r = await generateImage({prompt: 'an apple'}, undefined)
    assert.ok(r && typeof r.code === 'number', '必须回信封不抛异常')
    assert.ok([4001, 4002].includes(r.code), '应落参数/上游类失败码，实得 ' + r.code)
    assert.ok(!String(r.msg).includes('undefined'), 'msg 不带实现细节')
})

test('image 族三档配置齐（relay 出口同址、真实模型名对）', () => {
    for (const k of ['relay_image_pro', 'relay_image_flash', 'relay_image_low']) {
        const m = relayModels[k]
        assert.ok(m, `缺档位 ${k}`)
        assert.equal(m.family, 'image')
        assert.ok(m.baseURL && m.apiKey, `${k} baseURL/apiKey 未配`)
        assert.match(m.model, /^image-(pro|flash|low)$/, `${k} 模型名错 ${m.model}`)
    }
})

test('路由文件注册形状（autoPrefix 与既有 *-my 面同构，鉴权由全局钩子负责）', () => {
    const src = fs.readFileSync(path.join(here, '../../routes/core/image/root.js'), 'utf8')
    assert.match(src, /autoPrefix = '\/core\/image'/)
    assert.match(src, /post\('\/generation'/)
    assert.match(src, /required: \['prompt'\]/)
})

test('海外图像档：chat 端点出图 markdown → 解析为 b64（同信封，A-09）', async () => {
    let seenPath = ''
    const srv = http.createServer((req, res) => {
        seenPath = req.url || ''
        req.resume()
        req.on('end', () => {
            res.writeHead(200, {'content-type': 'application/json'})
            res.end(JSON.stringify({
                id: 'chatcmpl-test', object: 'chat.completion',
                choices: [{index: 0, message: {role: 'assistant', content: '![image_1](data:image/png;base64,QUJD)'}, finish_reason: 'stop'}],
            }))
        })
    })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    const port = srv.address().port
    globalThis.llm = {config: {models: {relay_oversea_image_flash: {baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'x', model: 'oversea-image-flash'}}}, logger: {warn: () => {}}}
    try {
        const r = await generateImage({prompt: 'an apple', llmModel: 'relay_oversea_image_flash'}, undefined)
        assert.equal(r.code, 0)
        assert.equal(r.data.b64, 'QUJD')
        assert.equal(r.data.model, 'oversea-image-flash')
        assert.match(seenPath, /\/chat\/completions$/, '海外图像应走 chat 端点而非 images/generations')
    } finally {
        await new Promise((r) => srv.close(r))
    }
})

test('海外图像档：chat 返回无图文本 → 4001 如实失败（不回假图）', async () => {
    const srv = http.createServer((req, res) => {
        req.resume()
        req.on('end', () => {
            res.writeHead(200, {'content-type': 'application/json'})
            res.end(JSON.stringify({id: 'x', object: 'chat.completion', choices: [{index: 0, message: {role: 'assistant', content: '抱歉，我无法生成这张图片'}, finish_reason: 'stop'}]}))
        })
    })
    await new Promise((r) => srv.listen(0, '127.0.0.1', r))
    const port = srv.address().port
    globalThis.llm = {config: {models: {relay_oversea_image_flash: {baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'x', model: 'oversea-image-flash'}}}, logger: {warn: () => {}}}
    try {
        const r = await generateImage({prompt: 'an apple', llmModel: 'relay_oversea_image_flash'}, undefined)
        assert.equal(r.code, 4001)
        assert.match(r.msg, /没有可用图片/)
    } finally {
        await new Promise((r) => srv.close(r))
    }
})
