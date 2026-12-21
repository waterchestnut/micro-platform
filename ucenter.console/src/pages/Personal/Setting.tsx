import React, {useEffect, useState} from 'react'
import {queryCurrentUser} from '@/services/ucenter/user'
import MobileEdit from './components/MobileEdit'
import EmailEdit from './components/EmailEdit'
import WechatBindEdit from './components/WechatBindEdit'
import CarsiBindInfo from './components/CarsiBindInfo'
import {PageLoading} from '@ant-design/pro-components'

interface UserInfo {
  mobile?: string
  email?: string
}

const Setting: React.FC = () => {
  const [userInfo, setUserInfo] = useState<UserInfo>({})
  const [loading, setLoading] = useState(true)
  const [refreshKey, setRefreshKey] = useState(0)

  const fetchUserInfo = async () => {
    setLoading(true)
    try {
      const res = await queryCurrentUser()
      if (res.code === 0 && res.data) {
        setUserInfo({
          mobile: res.data.mobile,
          email: res.data.email,
        })
      }
    } catch (error) {
      console.error('获取用户信息失败', error)
    } finally {
      setLoading(false)
    }
  }

  const handleRefresh = () => {
    setRefreshKey(prev => prev + 1)
    fetchUserInfo()
  }

  useEffect(() => {
    handleRefresh()
  }, [])

  return (
    <div key={refreshKey}>
      {
        loading ? (
          <PageLoading/>
        ) : (
          <>
            <MobileEdit mobile={userInfo.mobile} onEditFinish={handleRefresh}/>
            <EmailEdit email={userInfo.email} onEditFinish={handleRefresh}/>
            <WechatBindEdit onEditFinish={handleRefresh}/>
            <CarsiBindInfo/>
          </>
        )
      }
    </div>
  )
}

export default Setting
