# 交通路線動畫

多模式交通路線動畫工具 把一段旅程拆成飛機 地鐵 火車 巴士 步行等路段 在深色地圖上依序播放載具移動動畫 並可匯出 1920×1080 影片

無需安裝套件 無 build step 純 HTML CSS JavaScript

## 功能

- 12 種交通方式 飛機 高鐵 火車 地鐵 電車 巴士 汽車 計程車 渡輪 纜車 步行 單車 實際清單以 `segments.js` 的 `MODES` 為準
- 路段卡片 新增 編輯 複製 上移 下移 刪除 重新取得路線 每段可改顏色與動畫秒數
- 地點搜尋輸入起訖點名稱即時查詢 也可直接填經緯度 或在地圖上點選位置
- 播放控制 播放與暫停 進度拖曳 彩色路段區塊 速度切換 地鐵示意圖切換 標籤開關 點路段卡片跳到該段
- 快速生成 選範本 出發地 目的地 交通方式與速度 按生成動畫即可 預設台北 TPE 到維也納 VIE
- 範例旅程 台北到維也納 TPE → VIE 為預設 另有香港機場到酒店 桃園機場到香港 載入時逐段取得真實路線並顯示進度
- 進階客製化收合在下方 路段編輯 顏色 速度 GTFS 與 JSON 都在裡面
- 手動調整路線 查不到真實資料的路段可在地圖上新增 拖曳 刪除控制點
- GTFS 匯入 上傳公開 GTFS 檔案後把真實路線形狀套用到大眾運輸路段
- 旅程 JSON 匯出與匯入 瀏覽器 localStorage 自動儲存
- 影片匯出 1920×1080 16:9 30 FPS 依瀏覽器支援輸出 MP4 或 WebM

## 快速開始

需要透過本機伺服器開啟 直接雙擊 `index.html` 可能因瀏覽器安全限制讓部分功能失效

### macOS 與 Linux

```bash
cd travel-route-animator
python3 -m http.server 8000
```

然後開啟 <http://localhost:8000>

若系統只有 `python` 指令 改用 `python -m http.server 8000`

### Windows

雙擊 `start.bat` 會自動啟動伺服器並開啟瀏覽器

或手動執行

```bat
cd travel-route-animator
python -m http.server 8000
```

然後開啟 <http://localhost:8000>

停止伺服器 在終端機按 `Ctrl+C`

## 各交通方式的路線取得方式

| 交通方式 | 路線來源 | 說明 |
| --- | --- | --- |
| 飛機 纜車 | 大圓航線推估 | 以起訖點計算大圓路徑 非實際航班航路 |
| 汽車 計程車 巴士 | OSRM 道路路網 | 依 OpenStreetMap 道路資料規劃 巴士走一般道路 非公車專用道或固定站牌路線 |
| 步行 | OSRM 步行路網 | 依人行道與步道資料規劃 |
| 單車 | OSRM 單車路網 | 依單車可通行道路規劃 |
| 地鐵 高鐵 火車 電車 | Overpass 查詢 OSM 軌道與路線關係 | 找到對應路線關係時顯示真實軌道形狀 找不到時退回估計路線 |
| 渡輪 | OSM 航線查詢或估計 | 查不到航線資料時以直線估計 |

實際查詢細節由 `routing.js` 負責 上表為介面層的預期行為

## 準確度標示

每段路線都有資料狀態徽章 顏色與線型同步呈現

- **已驗證路線** 綠色實線 幾何來自真實路線資料 例如 OSRM Overpass 軌道關係或 GTFS 形狀
- **估計路線** 琥珀色虛線 查不到真實資料 以直線或大圓路徑推估 編輯區會顯示警告橫幅「找不到真實路線資料 目前顯示估計路線」不代表實際行駛路徑
- **手動調整** 藍色實線 由使用者拖曳控制點修正過

估計路線可點「手動調整路線」進入地圖編輯 點地圖新增控制點 拖曳移動 Alt 點選或右鍵刪除 完成後狀態改為手動調整

重要用途 例如正式簡報或對外發布前 請再核對官方路線資料

## GTFS 使用方式

GTFS 是大眾運輸班表與路線形狀的公開標準格式 匯入後可取得比推估更準確的真實行駛形狀

### 取得免費 GTFS 資料

- 各城市與營運商的開放資料平台 例如香港運輸署資料一線通 台灣交通部 TDX 平台
- Mobility Database <https://mobilitydatabase.org> 可搜尋全球公開 GTFS feed
- Transitland <https://www.transit.land> 公開 feed 索引

下載後解壓縮 會得到 `stops.txt` `shapes.txt` `routes.txt` `trips.txt` 等檔案 部分 feed 需註冊或遵守各自授權條款 使用前請先閱讀該 feed 的授權說明

### 在本工具套用

1. 先選取要套用的大眾運輸路段 確認起訖點座標大致正確
2. 在左側「GTFS 路線資料」選擇多個 `.txt` 檔 至少包含 `shapes.txt` `routes.txt` `trips.txt`
3. 輸入路線名稱或編號 例如 `Airport Express` 或 `A21`
4. 點「套用到選取路段」工具會找出該路線的形狀 依起訖點位置切出對應區段 並標示為已驗證路線 來源 GTFS

若路線名稱對不上 請打開 `routes.txt` 查看 `route_short_name` 與 `route_long_name` 欄位的實際寫法

## 影片匯出

- 規格 1920×1080 16:9 30 FPS
- 格式依瀏覽器 `MediaRecorder` 支援自動偵測 支援時輸出 MP4 否則輸出 WebM 匯出視窗會先顯示偵測結果
- 匯出為即時錄製 需時約等於動畫總長度 除以目前播放速度 錄製期間請保持分頁在前景 切換視窗或分頁可能造成掉幀
- 錄製中可取消 完成後點下載連結儲存檔案
- WebM 可用多數播放器與剪輯軟體開啟 需要 MP4 時可用 ffmpeg 轉檔

```bash
ffmpeg -i input.webm -c:v libx264 -pix_fmt yuv420p output.mp4
```

## 已知限制

- 地點搜尋與路線查詢依賴外部免費服務 Nominatim OSRM Overpass 有速率限制 查詢太頻繁可能被暫時拒絕 此時路段會退回估計路線
- 軌道類路線取決於 OpenStreetMap 是否有完整的路線關係資料 部分城市資料不全 只能顯示估計路線或需手動調整
- 巴士路線走一般道路路網 不含站牌停靠與專用道 除非匯入 GTFS
- 飛機路線為大圓推估 非實際航班航路與高度變化
- 影片即時錄製受裝置效能影響 低效能裝置可能掉幀 匯出長度上限受瀏覽器記憶體限制
- 自動儲存只存在目前瀏覽器的 localStorage 清除瀏覽器資料會遺失 請用 JSON 匯出備份
- 模組缺失時介面仍可開啟 頂部橫幅會列出缺少的模組 相關功能以估計或停用方式呈現

## 專案結構

```text
travel-route-animator/
├── index.html              介面骨架
├── start.bat               Windows 一鍵啟動
├── README.md
├── assets/
│   ├── css/
│   │   └── styles.css      深色地圖介面樣式
│   └── js/
│       ├── geo.js          地理計算 投影 距離 大圓路徑
│       ├── segments.js     路段與旅程模型 交通方式定義
│       ├── routing.js      地點搜尋與各模式路線查詢
│       ├── gtfs.js         GTFS 解析與形狀查詢
│       ├── renderer.js     Canvas 地圖渲染
│       ├── animation.js    播放時間軸
│       ├── export.js       影片匯出
│       └── app.js          介面邏輯與模組整合
└── tests/
```

`index.html` 依相依順序載入 geo segments routing gtfs renderer animation export app

## 資料來源與使用政策

- 地圖資料 © OpenStreetMap contributors 以 ODbL 授權提供 <https://www.openstreetmap.org/copyright>
- 地點搜尋 Nominatim 使用政策 <https://operations.osmfoundation.org/policies/nominatim/> 請勿大量或自動化濫用查詢 本工具已對輸入做 debounce
- 路線規劃 OSRM 公開伺服器 <https://router.project-osrm.org> 僅供合理用量
- 軌道查詢 Overpass API <https://overpass-api.de> 請遵守其公平使用原則
- GTFS 資料 依各 feed 發布者的授權條款使用

對外發布含地圖畫面的影片或截圖時 請保留 OpenStreetMap 標示
