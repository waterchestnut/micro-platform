import React, {useEffect, useState} from 'react'
import {Button, Card, Input, Alert, Typography, Space} from 'antd'
import {bindCarsiIdentity, getCarsiBindStatus} from '@/services/ucenter/carsiAuth'

const {Title, Paragraph} = Typography

/**
 * CARSI 首登绑定页
 * 学校侧 /platform-callback 未命中映射时 302 到此页（?pending=xxx）。
 * 流程：引导用户以任一方式完成平台登录（账密/短信/教务统一认证等，登录页 retUrl 回跳本页）
 * → 已登录态下提交绑定；学号/职工号可手填，留空由后端从教务对接记录自动带出。
 */
const CarsiBindPage: React.FC = () => {
  const [pending, setPending] = useState('')
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null)
  const [bound, setBound] = useState(false)
  const [schoolUserId, setSchoolUserId] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [tip, setTip] = useState('')
  /** 已绑其他账号 → 等待用户确认换绑 */
  const [askOverwrite, setAskOverwrite] = useState(false)

  useEffect(() => {
    const token = new URLSearchParams(location.search).get('pending') || ''
    setPending(token)
    if (!token) return
    getCarsiBindStatus()
      .then((res: any) => {
        if (res?.code === 0) {
          setLoggedIn(true)
          setBound(!!res.data?.bound)
        } else {
          setLoggedIn(false)
        }
      })
      .catch(() => setLoggedIn(false))
  }, [])

  if (!pending) {
    return (
      <div style={{maxWidth: 480, margin: '120px auto', padding: 16}}>
        <Alert type="error" message="缺少绑定票据" description="请重新从登录页发起 CARSI 登录" showIcon/>
      </div>
    )
  }

  const goLogin = () => {
    location.href = '/user/login?retUrl=' + encodeURIComponent('/user/carsi-bind?pending=' + encodeURIComponent(pending))
  }

  const doBind = async (overwrite = false) => {
    setSubmitting(true)
    setTip('')
    try {
      const res: any = await bindCarsiIdentity(pending, schoolUserId, overwrite)
      if (res?.code === 0) {
        const redirect = res.data?.redirect
        setTip('绑定成功，正在跳转…')
        setTimeout(() => {
          if (redirect) {
            location.href = redirect
          } else {
            location.href = '/user/login?retUrl=' + encodeURIComponent('/')
          }
        }, 800)
      } else if (res?.data?.boundToOther || res?.code === 8009) {
        setAskOverwrite(true)
        setTip(res?.msg || '该CARSI身份已绑定其他账号')
      } else {
        setTip(res?.msg || '绑定失败')
      }
    } catch (e: any) {
      setTip(e?.message || '绑定失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div style={{maxWidth: 480, margin: '100px auto', padding: 16}}>
      <Card>
        <Title level={4}>绑定 CARSI 身份</Title>
        <Paragraph type="secondary">
          您的 CARSI 身份尚未关联本平台账号。请先使用学校账号登录，登录后回到本页面完成绑定。
        </Paragraph>
        {loggedIn === null && <Paragraph type="secondary">检查登录状态…</Paragraph>}
        {loggedIn === false && (
          <Space direction="vertical" style={{width: '100%'}}>
            <Button type="primary" block onClick={goLogin}>去登录（登录后自动返回本页）</Button>
          </Space>
        )}
        {loggedIn === true && bound && (
          <Alert type="success" message="当前账号已绑定 CARSI 身份" description="可直接返回使用，或前往个人中心查看绑定详情" showIcon/>
        )}
        {loggedIn === true && !bound && (
          <Space direction="vertical" style={{width: '100%'}}>
            <Input
              placeholder="学号/职工号（教务统一认证登录可留空，自动带出）"
              value={schoolUserId}
              onChange={(e) => setSchoolUserId(e.target.value)}
              maxLength={64}
            />
            <Button type="primary" block loading={submitting} onClick={() => doBind(false)}>确认绑定</Button>
            {askOverwrite && (
              <Button danger block loading={submitting} onClick={() => doBind(true)}>
                换绑到当前账号（解除原账号绑定）
              </Button>
            )}
            {tip && <Paragraph type="warning">{tip}</Paragraph>}
          </Space>
        )}
      </Card>
    </div>
  )
}

export default CarsiBindPage
