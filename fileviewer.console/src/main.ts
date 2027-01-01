import { createApp } from 'vue'
import { createPinia } from 'pinia'
import FileViewer from '@flyfish-group/file-viewer3'
import { setDefaultFileViewerAssetBaseUrl } from '@file-viewer/core/assets'
import '@flyfish-group/file-viewer3/dist/file-viewer3.css'
import App from './App.vue'
import router from './router'
import './styles/global.css'

// file-viewer 3.x 部分运行时资产(如 CAD 的 wasm/cad/<ver>/)是相对路径,默认从 <script src> 启发式
// 推资产基址——SPA 子路由(/preview/:fileCode)下该启发式不可靠,钉死站点根(12-25 vendor 落位同源)
setDefaultFileViewerAssetBaseUrl('/')

const app = createApp(App)

app.use(createPinia())
app.use(router)
app.use(FileViewer)

app.mount('#app')
