/**
 * @fileOverview 海外图像族解析单测（A-09，离线可跑）
 * @module test/services/overseaImage
 */
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
    isOverseaImageModel, pickImageModelKey, parseImageMarkdown, fetchImageAsB64, imageFromMarkdown, contentToText,
} from '../../services/core/overseaImage.js'

test('pickImageModelKey：image 族与 oversea_image 族白名单原样保留，其余回落 flash', () => {
    for (const k of ['relay_image_pro', 'relay_image_flash', 'relay_image_low', 'relay_oversea_image_pro', 'relay_oversea_image_flash', 'relay_oversea_image_low']) {
        assert.equal(pickImageModelKey(k), k)
    }
    assert.equal(pickImageModelKey('relay_qwen_pro'), 'relay_image_flash')
    assert.equal(pickImageModelKey(undefined), 'relay_image_flash')
    assert.equal(pickImageModelKey(''), 'relay_image_flash')
    assert.equal(isOverseaImageModel('relay_oversea_image_flash'), true)
    assert.equal(isOverseaImageModel('relay_image_flash'), false)
    assert.equal(isOverseaImageModel('relay_oversea_pro'), false)
})

test('parseImageMarkdown：data URI 直接取 b64（含换行空白剔除）', () => {
    const b64 = 'iVBORw0KGgoAAAANSUhEUg=='
    const got = parseImageMarkdown(`好的：\n![image_1](data:image/png;base64,${b64})`)
    assert.deepEqual(got, {b64})
    const wrapped = parseImageMarkdown(`![image_1](data:image/png;base64,iVBORw0K\nGgoAAAANSUhEUg==)`)
    assert.deepEqual(wrapped, {b64})
})

test('parseImageMarkdown：markdown 链接取 url；纯文本/空串/空 data URI 返回 null', () => {
    assert.deepEqual(parseImageMarkdown('![x](https://cdn.example.com/a.png)'), {url: 'https://cdn.example.com/a.png'})
    assert.deepEqual(parseImageMarkdown('![x]( http://cdn.example.com/a.png )'), {url: 'http://cdn.example.com/a.png'})
    assert.equal(parseImageMarkdown('今天天气不错'), null)
    assert.equal(parseImageMarkdown(''), null)
    assert.equal(parseImageMarkdown(null), null)
    assert.equal(parseImageMarkdown('![x](data:image/png;base64,)'), null)
})

test('fetchImageAsB64：成功转 base64；非 2xx/异常/空体返回 null', async () => {
    const bytes = Buffer.from('png-bytes')
    const ok = await fetchImageAsB64('https://x/a.png', {fetchImpl: async () => ({ok: true, arrayBuffer: async () => bytes})})
    assert.equal(ok, bytes.toString('base64'))
    assert.equal(await fetchImageAsB64('https://x/a.png', {fetchImpl: async () => ({ok: false})}), null)
    assert.equal(await fetchImageAsB64('https://x/a.png', {fetchImpl: async () => ({ok: true, arrayBuffer: async () => new ArrayBuffer(0)})}), null)
    assert.equal(await fetchImageAsB64('https://x/a.png', {fetchImpl: async () => { throw new Error('boom') }}), null)
})

test('imageFromMarkdown：data URI 不触网；URL 走下载；无图返回 null', async () => {
    const calls = []
    const fetchImpl = async (url) => {
        calls.push(url)
        return {ok: true, arrayBuffer: async () => Buffer.from('img:' + url)}
    }
    const b64a = await imageFromMarkdown('![x](data:image/png;base64,QUJD)', {fetchImpl})
    assert.equal(b64a, 'QUJD')
    assert.equal(calls.length, 0)
    const b64b = await imageFromMarkdown('![x](https://cdn.example.com/b.png)', {fetchImpl})
    assert.equal(b64b, Buffer.from('img:https://cdn.example.com/b.png').toString('base64'))
    assert.deepEqual(calls, ['https://cdn.example.com/b.png'])
    assert.equal(await imageFromMarkdown('no image here', {fetchImpl}), null)
})

test('contentToText：字符串原样、分段数组拼接、其他空串', () => {
    assert.equal(contentToText('abc'), 'abc')
    assert.equal(contentToText([{type: 'text', text: 'a'}, 'b', {type: 'image'}]), 'a\nb\n')
    assert.equal(contentToText(null), '')
    assert.equal(contentToText({}), '')
})
