import {history, useModel} from '@umijs/max'
import {Avatar, Button, Checkbox, ConfigProvider, Flex, Input, Modal, Segmented, Space, Spin, theme} from 'antd'
import {
  FileTextOutlined,
  BookOutlined,
  TeamOutlined,
  GiftOutlined,
  ReadOutlined,
  VideoCameraOutlined,
  SolutionOutlined,
  ExperimentOutlined,
  FormOutlined,
  PlusOutlined,
  CloseOutlined,
  SendOutlined,
  AppstoreOutlined,
  RightOutlined,
  ArrowUpOutlined,
  ArrowDownOutlined,
  LockOutlined,
  LoginOutlined,
} from '@ant-design/icons'
import React, {useState, useEffect} from 'react'
import {registerCatalog, XCard} from '@ant-design/x-card'
import type {Catalog, XAgentCommand_v0_9} from '@ant-design/x-card'
import {CARD_LIST, fetchCardA2UICommands} from './mockData'
import {CardText, CardHighlight, CardList, CardSchedule, CardContent} from './components'
import catalog from './catalog.json'
import {getPCWidgets, removeHomeWidget, getShowWidgets, saveHomeWidgets} from '@/services/app/widget'
import {request} from '@umijs/max'
import {getDocHttpUrl, getDefaultLogoUrl} from '@/utils/util'
import {useFulltextSchedule} from '@/components/Fulltext'
// @ts-ignore
const gatewayBaseUrl = (typeof API_GATEWAY_BASE !== 'undefined') ? API_GATEWAY_BASE : ''
import {toLogin} from '@/utils/authority'
import {Footer} from '@/components'

const {useToken} = theme

registerCatalog(catalog as unknown as Catalog)

const chatTypes = [
  {value: 'chat', label: '对话'},
]

const placeholderMap = {
  'chat': `您可以向我提问，例如：我今天有什么工作需要完成`,
}

interface CardState extends APPAPI.Widget {
  id: string
  title: string
  icon?: React.ReactNode
  commands: XAgentCommand_v0_9[]
  loading: boolean
  error?: string
}

const cardIcons: Record<string, React.ReactNode> = {
  card_research: <ExperimentOutlined/>,
  card_subscribe: <FileTextOutlined/>,
  card_group_read: <TeamOutlined/>,
  card_scholar: <TeamOutlined/>,
  card_crowd: <GiftOutlined/>,
  card_foleac: <ReadOutlined/>,
  card_call_course: <VideoCameraOutlined/>,
  card_crowd_learn: <GiftOutlined/>,
  card_mopit: <SolutionOutlined/>,
  card_graduate: <BookOutlined/>,
  card_affair: <FormOutlined/>,
}

/**
 * 未登录引导面板：替代卡片网格区。
 * 卡片接口需鉴权（游客调用返回 4002 会触发全局"会话超时"弹窗），
 * 故未登录时不发起任何小卡片请求，以品牌渐变面板引导用户走统一身份认证。
 */
const GuestLoginPanel: React.FC = () => {
  const {token} = theme.useToken()
  const previews = [
    {icon: <FileTextOutlined/>, title: '科研动态'},
    {icon: <TeamOutlined/>, title: '团队协作'},
    {icon: <ExperimentOutlined/>, title: '学术调研'},
  ]
  return (
    <div
      style={{
        flex: 1,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        paddingTop: 24,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 680,
          textAlign: 'center',
          padding: '48px 32px 40px',
          borderRadius: 16,
          border: `1px solid ${token.colorBorderSecondary}`,
          background: `linear-gradient(160deg, ${token.colorPrimaryBg} 0%, ${token.colorBgContainer} 55%, ${token.colorFillQuaternary} 100%)`,
          boxShadow: token.boxShadowTertiary,
        }}
      >
        <div
          style={{
            width: 64,
            height: 64,
            borderRadius: '50%',
            background: `${token.colorPrimary}1a`,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 16,
          }}
        >
          <LockOutlined style={{fontSize: 28, color: token.colorPrimary}}/>
        </div>
        <div style={{fontSize: 20, fontWeight: 600, marginBottom: 10}}>登录后开启你的专属工作台</div>
        <div style={{color: token.colorTextSecondary, lineHeight: 1.9, marginBottom: 28, fontSize: 14}}>
          工作台卡片为你汇总待办任务、科研动态、学习进度与资源更新
          <br/>
          登录统一身份认证后即可加载属于你的内容
        </div>
        <Button type='primary' size='large' icon={<LoginOutlined/>} onClick={() => toLogin()}>
          立即登录
        </Button>
        <div style={{marginTop: 14, color: token.colorTextTertiary, fontSize: 13}}>
          将跳转至统一身份认证页面，登录完成后自动返回本页
        </div>
        <Flex justify='center' gap={12} style={{marginTop: 36, opacity: 0.5}}>
          {previews.map((p) => (
            <div
              key={p.title}
              style={{
                width: 150,
                padding: '12px 14px',
                borderRadius: 10,
                border: `1px dashed ${token.colorBorder}`,
                background: token.colorBgContainer,
                textAlign: 'left',
              }}
            >
              <Flex align='center' gap={6}>
                <span style={{color: token.colorPrimary}}>{p.icon}</span>
                <span style={{fontSize: 13}}>{p.title}</span>
              </Flex>
              <div style={{marginTop: 10, height: 6, borderRadius: 3, background: token.colorFillSecondary}}/>
              <div style={{marginTop: 6, height: 6, width: '70%', borderRadius: 3, background: token.colorFillSecondary}}/>
            </div>
          ))}
        </Flex>
      </div>
    </div>
  )
}

const Index: React.FC = () => {
  const {token} = useToken()
  const {initialState} = useModel('@@initialState')
  const {scheduleFulltext} = useFulltextSchedule()
  const [cards, setCards] = useState<CardState[]>([])
  const [inputValue, setInputValue] = useState('')
  const [selectedType, setSelectedType] = useState<string>('chat')
  const [typePlaceholder, setTypePlaceholder] = React.useState<string>(placeholderMap.chat);
  const [addOpen, setAddOpen] = useState(false)
  const [allWidgets, setAllWidgets] = useState<APPAPI.Widget[]>([])
  const [pickedCodes, setPickedCodes] = useState<string[]>([])
  /*未登录不调小卡片接口（4002 会触发全局登录弹窗），改渲染登录引导面板*/
  const isLogin = !!initialState?.currentUser

  const loadMockCards = async () => {
    const cardStates: CardState[] = CARD_LIST.map((card) => ({
      id: card.id,
      title: card.title,
      icon: cardIcons[card.id],
      commands: [],
      loading: true,
      widgetCode: card.id,
      clientCode: 'test',
    }))
    setCards(cardStates)

    const loadedCards = await Promise.all(
      CARD_LIST.map(async (card) => {
        const commands = await fetchCardA2UICommands(card.id)
        return {
          id: card.id,
          title: card.title,
          icon: cardIcons[card.id],
          commands,
          loading: false,
          widgetCode: card.id,
          clientCode: 'test',
        }
      })
    )
    setCards(loadedCards)
  }

  const loadRemoteCards = async () => {
    console.log('Loading remote cards...')
    const cardStates: CardState[] = (await getPCWidgets()).map((card) => ({
      id: card.widgetCode,
      title: card.widgetName || '',
      icon: null,
      commands: [],
      loading: true,
      ...card
    }))
    setCards(cardStates)

    /*单卡接口失败不拖垮整区：allSettled 逐项隔离，失败卡显示占位与整体重试*/
    const results = await Promise.allSettled(
      cardStates.map(async (card) => {
        let url = card.apiUrl?.startsWith('http') ? card.apiUrl : `${gatewayBaseUrl}${card.apiUrl}` as string
        return ((await request(url, {
          method: 'GET',
          params: {surfaceId: card.id, homeEndpoint: 'pc'}
        }))?.data || []) as XAgentCommand_v0_9[]
      })
    )
    const loadedCards = cardStates.map((card, i) => {
      const r = results[i]
      if (r.status === 'fulfilled') {
        return {...card, commands: r.value, loading: false}
      }
      console.warn('home widget load failed:', card.id, r.reason)
      return {...card, commands: [], loading: false, error: '内容获取失败'}
    })
    setCards(loadedCards)
  }

  useEffect(() => {
    if (!isLogin) return
    //loadMockCards()
    loadRemoteCards()
  }, [isLogin])

  /*移除卡片：写用户排布记录（默认卡记 remove），再整体重载*/
  const handleRemoveCard = async (id: string) => {
    try {
      await removeHomeWidget(id)
      await loadRemoteCards()
    } catch (e) {
      console.error('移除小组件失败', e)
    }
  }

  const handleAddCard = async () => {
    try {
      const all = await getShowWidgets()
      setAllWidgets(all)
      setPickedCodes(cards.map((c) => c.id))
      setAddOpen(true)
    } catch (e) {
      console.error('获取小组件目录失败', e)
    }
  }

  /*弹窗确认：以已选序列为准整体保存（顺序即展示序，服务端原子全量语义）*/
  const handleAddConfirm = async () => {
    try {
      await saveHomeWidgets(pickedCodes)
      setAddOpen(false)
      await loadRemoteCards()
    } catch (e) {
      console.error('保存小组件排布失败', e)
    }
  }

  /*已选序列上下移*/
  const movePicked = (idx: number, delta: number) => {
    const next = [...pickedCodes]
    const j = idx + delta
    if (j < 0 || j >= next.length) return
    ;[next[idx], next[j]] = [next[j], next[idx]]
    setPickedCodes(next)
  }

  const handleSend = () => {
    if (selectedType === 'chat') {
      const params = inputValue.trim()
        ? `?initialQuery=${encodeURIComponent(inputValue.trim())}`
        : ''
      history.push('/chat' + params)
    }
  }

  return (
    <ConfigProvider
      theme={{
        components: {
          Segmented: {
            itemSelectedBg: token.colorPrimary,
            itemSelectedColor: '#fff',
            itemHoverBg: token.colorPrimaryHover,
            itemHoverColor: '#fff',
            itemActiveBg: token.colorPrimaryActive,
            trackPadding: 2,
          },
        },
      }}
    >
      <div
        style={{
          padding: '32px 40px',
          minHeight: 'calc(100vh - 64px)',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* 搜索区域 */}
        <div style={{margin: '40px auto', width: '100%', maxWidth: 800}}>
          <div
            style={{
              border: `1px solid ${token.colorBorder}`,
              borderRadius: 16,
              padding: '16px 20px',
              background: token.colorBgContainer,
              boxShadow: token.boxShadow,
            }}
          >
            <Input.TextArea
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              placeholder={typePlaceholder}
              autoSize={{minRows: 2, maxRows: 4}}
              variant='borderless'
              style={{fontSize: 14}}
            />
            <Flex justify='space-between' align='center' style={{marginTop: 8}}>
              <Segmented
                value={selectedType}
                onChange={(value) => {
                  setSelectedType(value as string)
                  // @ts-ignore
                  setTypePlaceholder(placeholderMap[value] || '');
                }}
                options={chatTypes}
                size='middle'
              />
              <Button
                type='primary'
                shape='circle'
                icon={<SendOutlined/>}
                onClick={handleSend}
              />
            </Flex>
          </div>
        </div>

        {/* 卡片网格区域 - 使用 XCard 渲染 A2UI 协议数据 */}
        {/*<div style={{ marginBottom: 16, textAlign: 'center' }}>
          <Button
            type='dashed'
            onClick={() => scheduleFulltext('117620368', { title: '测试资源标题' })}
          >
            测试全文调度
          </Button>
        </div>*/}
        {isLogin ? (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(480px, 1fr))',
            gap: 16,
            flex: 1,
            alignContent: 'flex-start',
          }}
        >
          {cards.map((card) => (
            <XCard.Box
              key={card.id}
              commands={card.commands}
              components={{
                CardText,
                CardHighlight,
                CardList,
                CardSchedule,
                CardContent,
              }}
            >
              <div
                style={{
                  border: `1px solid ${token.colorBorderSecondary}`,
                  borderRadius: token.borderRadius,
                  background: token.colorBgContainer,
                  overflow: 'hidden',
                }}
              >
                {/* Card Header */}
                <div
                  style={{
                    borderBottom: `1px solid ${token.colorBorderSecondary}`,
                    padding: '12px 16px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                >
                  <Flex align='center' gap={8}>
                    {
                      card.icon ?
                        <span style={{color: token.colorPrimary}}>{card.icon}</span>
                        : card.logoUrl ?
                          <Avatar src={getDocHttpUrl(card.logoUrl)} size={16} shape='circle'/>
                          : <Avatar src={getDefaultLogoUrl({endpoints: card.endpoints})} size={16} shape='circle' icon={<AppstoreOutlined/>}/>
                    }
                    <span
                      style={{fontWeight: 500, cursor: card.pcRedirectUrl ? 'pointer' : undefined}}
                      onClick={() => {
                        if (!card.pcRedirectUrl) return
                        if (card.pcRedirectUrl.startsWith('http')) {
                          window.open(card.pcRedirectUrl, '_blank')
                        } else {
                          history.push(card.pcRedirectUrl)
                        }
                      }}
                    >
                      {card.title}
                    </span>
                    {!!card.pcRedirectUrl && <RightOutlined style={{fontSize: 11, color: token.colorTextTertiary}}/>}
                  </Flex>
                  <Button
                    type='text'
                    size='small'
                    icon={<CloseOutlined style={{fontSize: 12}}/>}
                    onClick={() => handleRemoveCard(card.id)}
                    style={{color: token.colorTextTertiary}}
                  />
                </div>

                {/* Card Content */}
                <div style={{padding: '12px 16px 16px'}}>
                  {card.loading ? (
                    <Spin size='small'/>
                  ) : card.error ? (
                    <div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between'}}>
                      <span style={{color: token.colorTextTertiary, fontSize: 13}}>{card.error}</span>
                      <Button size='small' type='text' onClick={loadRemoteCards}>
                        重试
                      </Button>
                    </div>
                  ) : (
                    <XCard.Card id={card.id}/>
                  )}
                </div>
              </div>
            </XCard.Box>
          ))}

          {/* 添加卡片按钮 */}
          <div
            style={{
              border: `1px dashed ${token.colorBorder}`,
              borderRadius: token.borderRadius,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: 120,
              cursor: 'pointer',
              transition: 'all 0.3s',
              background: token.colorBgContainer,
            }}
            onClick={handleAddCard}
            onMouseEnter={(e) => {
              e.currentTarget.style.borderColor = token.colorPrimary
              e.currentTarget.style.color = token.colorPrimary
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.borderColor = token.colorBorder
              e.currentTarget.style.color = token.colorText
            }}
          >
            <Flex vertical align='center' gap={8}>
              <PlusOutlined style={{fontSize: 20}}/>
              <span style={{fontSize: 13, color: token.colorTextTertiary}}>添加卡片</span>
            </Flex>
          </div>
        </div>
        ) : (
          <GuestLoginPanel/>
        )}
        <Modal
          title='添加卡片'
          open={addOpen}
          onOk={handleAddConfirm}
          onCancel={() => setAddOpen(false)}
          okText='保存'
          cancelText='取消'
          width={520}
        >
          <Checkbox.Group
            value={pickedCodes}
            onChange={(vals) => setPickedCodes(vals as string[])}
            style={{display: 'flex', flexDirection: 'column', gap: 10, padding: '8px 4px'}}
          >
            {allWidgets.map((w) => (
              <Checkbox key={w.widgetCode} value={w.widgetCode}>
                <Flex align='center' gap={8}>
                  {w.logoUrl ? <Avatar src={getDocHttpUrl(w.logoUrl)} size={20} shape='square'/> : null}
                  <span>{w.widgetName}</span>
                  <span style={{color: token.colorTextTertiary, fontSize: 12}}>{w.description || w.clientCode}</span>
                </Flex>
              </Checkbox>
            ))}
          </Checkbox.Group>
          {pickedCodes.length > 1 && (
            <div style={{marginTop: 12, borderTop: `1px solid ${token.colorBorderSecondary}`, paddingTop: 8}}>
              <div style={{fontSize: 12, color: token.colorTextTertiary, marginBottom: 6}}>展示顺序（↑↓ 调整，新增项默认置底）</div>
              {pickedCodes.map((code, idx) => {
                const w = allWidgets.find((x) => x.widgetCode === code)
                return (
                  <Flex key={code} align='center' justify='space-between' style={{padding: '2px 0'}}>
                    <span style={{fontSize: 13}}>{idx + 1}. {w?.widgetName || code}</span>
                    <Space size={2}>
                      <Button size='small' type='text' disabled={idx === 0} icon={<ArrowUpOutlined style={{fontSize: 11}}/>} onClick={() => movePicked(idx, -1)}/>
                      <Button size='small' type='text' disabled={idx === pickedCodes.length - 1} icon={<ArrowDownOutlined style={{fontSize: 11}}/>} onClick={() => movePicked(idx, 1)}/>
                    </Space>
                  </Flex>
                )
              })}
            </div>
          )}
        </Modal>
        <Footer/>
      </div>
    </ConfigProvider>
  )
}

export default Index
