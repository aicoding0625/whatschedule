# Whatschedule — WhatsApp 個人行事曆助理

透過個人 WhatsApp 對話直接用自然口語安排、修改、查詢與刪除行程，並搭配本地 Web 行事曆介面與自動 WhatsApp 提醒。

## 功能特色

- **WhatsApp 即時收發（Baileys）**：直接在網頁介面掃描 QR Code 連結個人 WhatsApp，預設僅監聽「傳訊息給自己」對話，安全不打擾聯絡人。
- **AI 自然語言排程**：支援 Google Gemini 與 OpenAI 相容 API，可直接使用口語（例如「明天下午三點開會」「這週有什麼事？」「把明天的開會改到四點」）。
- **Web 行事曆介面**：支援月檢視、週檢視、行程清單，可點擊日期手動新增或編輯行程，與 WhatsApp 即時同步（SSE）。
- **行程前 WhatsApp 自動提醒**：背景排程器會在行程開始前透過 WhatsApp 提醒你。
- **網頁模擬測試面板**：還沒連結 WhatsApp 前，即可在右側對話面板測試 AI 排程。

## 快速開始

1. 安裝相依套件：
   ```bash
   npm install
   ```

2. 啟動開發伺服器（同時啟動後端 `3001` 與前端 `5173`）：
   ```bash
   npm run dev
   ```
   打開瀏覽器前往 `http://localhost:5173`。

3. 設定 AI API Key：
   - 點擊網頁右上角「**設定**」，填入你的 **Gemini API Key** 或 **OpenAI API Key** 並儲存（也可直接填在 `.env` 中）。

4. 連結 WhatsApp：
   - 在右側「**WhatsApp 連線狀態**」點擊「**連結 WhatsApp**」，用手機 WhatsApp 掃描畫面上的 QR Code。
   - 連線完成後，打開手機 WhatsApp 的「**傳訊息給自己**」聊天室，直接傳送訊息就能管理行程！

## 正式建置與執行

```bash
npm run build
npm start
```
啟動後直接開啟 `http://localhost:3001` 即可。

## 資料儲存位置

- SQLite 資料庫：`data/whatschedule.db`
- WhatsApp 登入工作階段：`data/wa-auth/`
