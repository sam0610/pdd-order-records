# 拼多多訂單記錄

上載拼多多訂購、AlipayHK 支付同物流收貨截圖，用 Google Gemini 讀出資料，自動整理成訂單記錄，並配對每張訂單嘅支付同收貨狀態。

## 功能

- **一次過上載**：訂購、支付、收貨三種截圖可以一齊揀，次序不拘；亦可以拖放或者貼上（⌘V）。
- **Gemini 辨認**：讀出訂單號、下單時間、店舖、商品、數量、實付金額、港幣金額、匯率、付款方式、交易時間、取件碼、物流單號等。
- **截圖標示**：喺截圖上用黃框標出 **訂單號**，紅框標出 **金額**，藍框標出 **日期時間**（訂購圖嘅下單時間、支付圖嘅交易成功時間；支付圖冇日期就標狀態列時鐘）（Gemini 回傳 `box_2d` 座標）。
- **自動配對**
  - 訂購 ↔ 收貨：用訂單號。
  - 訂購 ↔ 支付：人民幣金額相同，再揀時間最接近嗰張。有「交易成功時間」就用佢；冇日期嘅「支付成功」頁就用截圖頂部嘅狀態列時鐘。
  - 只靠金額配對嘅會標「請核對」，可以手動更改。
- **PDF 詳細報告**：每張訂單一版 A4，有訂購、支付、收貨三欄一般資料，附三張標示截圖。撳上面「PDF 報告」批次輸出（跟住目前篩選），或者撳每張訂單卡嘅「PDF」單獨輸出。
- **匯出**：複製表格（貼上 Excel／Google 試算表）、下載 CSV、下載標示圖 ZIP（按訂單號分資料夾：`訂購.jpg`、`支付.jpg`、`收貨.jpg`）。
- **備份／還原**：資料存喺瀏覽器 IndexedDB，可以匯出成 JSON 備份檔再還原。

## 使用

1. 喺 [Google AI Studio](https://aistudio.google.com/apikey) 攞一個 Gemini API key。
2. 打開網頁，撳「設定」貼上 API key（只存喺你部機嘅瀏覽器 localStorage）。
3. 上載截圖。

模型預設 `gemini-3.8-flash`，可以喺「設定」改做 `gemini-flash-latest` 等。

## 本機執行

純靜態網頁，冇 build step：

```bash
python3 -m http.server 8000
```

然後打開 http://localhost:8000 。亦可以用 GitHub Pages 發佈。

## 私隱

- 截圖同記錄只存喺你嘅瀏覽器，唔會上傳去任何伺服器。
- 辨認時會將截圖（已縮細）直接由瀏覽器傳送去 Google Gemini API。
- API key 存喺瀏覽器 localStorage。建議喺 Google Cloud Console 將 key 限制為只可以由你嘅網址使用（HTTP referrer 限制）。

## 檔案

- `index.html`：頁面
- `style.css`：樣式
- `app.js`：上載、Gemini 呼叫、標示、儲存、匯出
- `match.js`：配對邏輯（可以用 Node `require` 嚟測試）
