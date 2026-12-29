/**
 * @fileOverview 内容审核端点（A-01）：供业务服务内网调用判定文字/图片风险
 * @module routes/core/moderate
 */
import {getDefaultResponseSchema} from '../../../plugins/format-reply.js'
import {moderateCheck} from '../../../services/core/moderation/index.js'

export const autoPrefix = '/core/moderate'

export default async function (fastify, opts) {
    fastify.post('/check', {
        schema: {
            tags: ['moderation'],
            description: '内容安全判定（内网互信身份 user-info）：文本走规则词表，fileCode 经 doc.api 提取文本（含 OCR）后合并判定；'
                + '返回 {pass, labels[{category,level,confidence}], suggestion: pass|review|block, reason}。'
                + '业务侧当前按影子模式只记录告警不阻断，后续可切拦截。',
            summary: '内容审核检查',
            body: {
                type: 'object',
                properties: {
                    text: {type: 'string', maxLength: 4000, description: '待检文本（名称/描述/文案/留言）'},
                    fileCode: {type: 'string', maxLength: 120, description: '待检图片或文件号（doc.api fileCode，服务端内网取文）'},
                    scene: {type: 'string', maxLength: 40, description: '场景标签：design-adopt / upload-generate / market-share / evidence'},
                },
                anyOf: [{required: ['text']}, {required: ['fileCode']}],
            },
            response: {
                default: getDefaultResponseSchema({
                    pass: {type: 'boolean'},
                    labels: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                category: {type: 'string'},
                                level: {type: 'string'},
                                confidence: {type: 'number'},
                            },
                        },
                    },
                    suggestion: {type: 'string'},
                    reason: {type: 'string'},
                    viaOcr: {type: 'boolean'},
                }),
            },
        },
    }, async function (request, reply) {
        if (!request.userInfo?.userCode) {
            const err = new Error('缺少有效的用户身份（user-info）')
            err.statusCode = 401
            throw err
        }
        const {text, fileCode, scene} = request.body || {}
        return await moderateCheck({text, fileCode, scene, userInfo: request.userInfo})
    })
}
