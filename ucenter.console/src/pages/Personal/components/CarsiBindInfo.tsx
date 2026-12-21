import React, {useEffect, useState} from 'react'
import {Button, Card, Descriptions, Modal, Popconfirm, Tag, Typography, message} from 'antd'
import {getCarsiBindStatus, unbindCarsiIdentity, getCarsiLoginUrl} from '@/services/ucenter/carsiAuth'

const {Text} = Typography

/**
 * CARSI 绑定状态展示与解绑/换绑操作（个人中心）
 * 绑定动作在首登流程完成（/user/carsi-bind）；换绑=重新走一次 CARSI 认证（绑定页确认覆盖）。
 */
const CarsiBindInfo: React.FC = () => {
  const [info, setInfo] = useState<any>(null)
  const [acting, setActing] = useState(false)

  const refresh = () => {
    getCarsiBindStatus()
      .then((res: any) => {
        if (res?.code === 0) setInfo(res.data)
      })
      .catch(() => {})
  }

  useEffect(refresh, [])

  const doUnbind = async (force = false) => {
    setActing(true)
    try {
      const res: any = await unbindCarsiIdentity(force)
      if (res?.code === 0) {
        message.success(res.msg || '解绑成功')
        refresh()
      } else if (res?.code === 8010) {
        /*无其他登录方式：二次确认后才强制解绑*/
        Modal.confirm({
          title: '该账号没有其他登录方式',
          content: '解绑后将无法登录该账号（账号数据保留）。建议先设置密码或绑定手机号。仍要强制解绑吗？',
          okText: '强制解绑',
          okButtonProps: {danger: true},
          onOk: () => doUnbind(true),
        })
      } else {
        message.error(res?.msg || '解绑失败')
      }
    } finally {
      setActing(false)
    }
  }

  /** 换绑：重新发起 CARSI 认证，领取时命中他人映射会自动进入绑定页换绑确认流程 */
  const goRebind = () => {
    const w = 900, h = 700
    const popup = window.open(getCarsiLoginUrl(), 'carsiLogin', `width=${w},height=${h},left=${(screen.width - w) / 2},top=${(screen.height - h) / 2}`)
    if (!popup) message.warning('请允许浏览器弹窗后重试')
  }

  return (
    <Card title="CARSI 联邦身份" size="small">
      {info ? (
        info.bound ? (
          <>
            <Descriptions column={1} size="small">
              <Descriptions.Item label="绑定状态"><Tag color="green">已绑定</Tag></Descriptions.Item>
              <Descriptions.Item label="所属学校"><Text>{info.idpDomain || '-'}</Text></Descriptions.Item>
              <Descriptions.Item label="本校学号/职工号"><Text>{info.schoolUserId || '未填写'}</Text></Descriptions.Item>
              <Descriptions.Item label="绑定方式"><Text>{info.bindBy === 'edu-auto' ? '教务认证自动带出' : (info.bindBy === 'manual' ? '手动绑定' : '首登自动建号')}</Text></Descriptions.Item>
            </Descriptions>
            <div style={{marginTop: 12}}>
              <Popconfirm title="确认解绑 CARSI 身份？" onConfirm={() => doUnbind(false)} okText="解绑" cancelText="取消">
                <Button danger size="small" loading={acting}>解绑</Button>
              </Popconfirm>
              <Button size="small" style={{marginLeft: 8}} onClick={goRebind}>换绑</Button>
            </div>
          </>
        ) : (
          <Text type="secondary">未绑定 CARSI 身份。可在登录页通过「CARSI 登录」发起并自动完成绑定。</Text>
        )
      ) : (
        <Text type="secondary">查询中…</Text>
      )}
    </Card>
  )
}

export default CarsiBindInfo
