/**
 * @fileOverview CARSI用户与平台用户的关联映射
 * @author
 * @module
 */

import mongoose from 'mongoose'

const Schema = mongoose.Schema

const carsiUserSchema = new Schema({
    /** carsi-persistent-uid（解密后），CARSI给该SP的永久用户别名，作为映射唯一键 */
    uid: {type: String, required: true, description: 'CARSI持久化用户标识'},
    /** 绑定的平台用户标识 */
    userCode: {type: String, required: true, description: '平台用户标识'},
    /** 用户显示名称 */
    displayName: {type: String, description: '显示名称'},
    /** 邮箱 */
    email: {type: String, description: '邮箱'},
    /** 原始carsi-affiliation，形如 student@zju.edu.cn */
    affiliation: {type: String, description: '身份归属'},
    /** 从affiliation解析出的机构域名，如 zju.edu.cn，用于映射学校 */
    idpDomain: {type: String, description: '所属学校域名'},
    /** 解析后的角色: student / teacher */
    role: {type: String, description: '角色'},
    /** 本校教务用户ID（学号/职工号）：首登绑定链路写入，来源见 bindBy */
    schoolUserId: {type: String, default: '', description: '本校教务用户ID（学号/职工号）'},
    /** 绑定方式：auto-register 首登自动建号 / edu-auto 教务统一认证登录后自动绑定 / manual 登录后手动绑定 */
    bindBy: {type: String, default: '', description: '绑定方式'},
    /** 插入时间 */
    insertTime: {type: Date, default: () => new Date(), description: '插入时间'},
    /** 最近更新时间 */
    updateTime: {type: Date, default: () => new Date(), description: '最近更新时间'},
})

carsiUserSchema.index({uid: 1}, {unique: true})
carsiUserSchema.index({userCode: 1})
carsiUserSchema.index({schoolUserId: 1})

export default carsiUserSchema