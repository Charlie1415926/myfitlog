# 自新增動作只同步給指定會員（不公開）

管理員的自新增動作可以發布到 Firestore 私有集合 `memberSharedExercises`，
只有管理員與一位指定會員（已驗證 Google email）能讀；訪客與其他登入帳號
都讀不到。前端 JS 不含會員 email，權限完全由 Firestore rules 決定。

## 啟用步驟（一次性）

1. Firebase Console → Firestore Database → Rules。
2. 保留既有全部規則，只把 `firestore.rules` 裡的
   `match /memberSharedExercises/{exerciseId}` 片段加進
   `match /databases/{database}/documents` 區塊內。
3. 在 Console 貼上的版本把 `ADMIN_EMAIL` 換成 `firebase-config.js` 的
   `FIREBASE_ADMIN_EMAIL`、`MEMBER_EMAIL` 換成指定會員的 email。
   **不要把會員 email commit 進這個公開 repo**（repo 裡只留佔位符）。
4. 檢查既有規則有沒有寬鬆 wildcard（例如 `match /catalog/{document=**}`
   或頂層 `match /{document=**}` 允許公開讀取）。Firestore 是「任一 match
   允許就放行」，wildcard 會蓋過限制性 match；共享集合刻意放在頂層而非
   `/catalog` 底下，但仍須確認沒有 wildcard 涵蓋它，有的話先縮小範圍。
5. 發布 rules。未發布前此功能不生效：管理員按同步會得到權限錯誤，
   會員端讀不到共享動作（其餘功能不受影響）。

替代方案：若不想在 rules 寫 email，可改用 uid
（`request.auth.uid == 'MEMBER_UID'`，uid 在 Console → Authentication 查），
email 換帳號時需更新；email 方案則要求該帳號 email 已驗證。

## 管理員操作

1. 以管理員帳號登入網站，切到日常訓練模式（非「管理員」公用庫模式），
   等同步完成。
2. 帳號選單按「同步我的自新增動作給會員」，confirm 會顯示筆數。
3. 發布範圍：目前可見的自新增動作——被你的紀錄／清單／圖片引用的
   legacy 動作（靜態 catalog 版本，含肌肉修正）＋你的私人自建定義，
   去重、排除公用 DB（fedb）動作、排除你已隱藏的。未被引用的舊動作
   不發布。
4. 以後新增或修改自新增動作後，再按一次即可更新；可重複執行（冪等）。
5. **刪除不傳播**：你之後刪掉的動作，共享副本會保留，避免她已記錄的
   動作定義消失。要真的下架，需到 Firebase Console 手動刪
   `memberSharedExercises` 裡對應文件。

## 會員端看到什麼

- 登入後（overlay-v3 與 snapshot-v2 兩種儲存模式都支援）動作清單會多出
  管理員共享的自新增動作，含說明、肌群、影片連結（`videoUrl`）。
- 她的訓練紀錄、清單、圖片設定完全不被寫入；共享只合併動作定義。
- 她自己改過的同一個動作以她的版本優先；她隱藏／刪除過的維持隱藏；
  她也可以把共享動作改回管理員版本（恢復預設）。
- 共享動作不計入她的自建動作配額，也不出現在「新增動作」清單。
- 圖片：管理員的個人圖片設定（thumbnailOverrides）不共享，她看到的是
  系統預設圖或無圖；她可以自己加圖。

## 注意

- 訪客模式不請求共享集合，也看不到這些動作。
- 其他登入帳號請求會被 rules 拒絕，前端靜默處理，不影響其餘功能。
- 管理員日常模式顯示維持原樣，不會因共享集合出現重複動作。

## 清除隱藏舊動作並換公用庫版本（三階段）

管理員有 26 個未被自己紀錄／清單／圖片引用的舊自新增動作（隱藏中）。
清除前必須先讓會員把紀錄遷移到公用庫對應動作，否則她的舊紀錄會失去
動作名稱顯示。流程分三階段，每階段都要人工確認：

### 階段 A：管理員檢查並發布計畫

1. 日常訓練模式 → 帳號選單「檢查隱藏舊動作」。
2. 清單逐則顯示建議的公用庫對應與信心分級（明確對應／可能對應／
   無對應）。對應建議依中文名相似度（與 fedb 中文名比對）、器材、
   主要肌群評分；明確對應預設勾選，無對應預設「保留」。
3. 可逐則改選對應動作、改選「保留」（定義改放 `memberSharedExercises`
   私有共享區，只給她看），或取消勾選（不處理、定義保留）。
4. 按「發布遷移計畫給會員」：計畫寫入
   `memberMigrations/legacy-cleanup-v1`（管理員寫、會員讀），
   「保留」的定義先同步到私有共享區。

### 階段 B：會員確認並遷移（紀錄不遺失）

1. 她登入後會看到提示，帳號選單出現「整理舊動作（換公用庫版本）」。
2. 按下後顯示對照清單，她確認才執行；不會靜默改她的紀錄。
3. 執行前先把受影響的紀錄／清單／圖片／個人定義原值備份到她
   `settings/legacy-cleanup-v1-backup` 並讀回驗證，備份失敗就中止、
   原資料不動；同一計畫重跑不會覆寫原始備份。
4. 遷移內容：紀錄 history 合併到公用庫動作（依日期排序，完全相同
   的條目去重，不同內容都保留）；清單引用替換；圖片設定搬移
   （目標已有圖片時保留目標、舊的留在備份並回報）；她改過的舊定義
   在目標無個人覆寫時轉為目標的個人覆寫，兩邊都改過則都保留並回報，
   隱藏標記不帶到公用庫版本。
5. 完成後寫入 `memberMigrations/legacy-cleanup-v1-status`
   （她只能寫這份狀態文件，改不了計畫）。中途失敗可重新執行續完
   （冪等），備份保留可回復。

### 階段 C：清除定義（會員完成後才解鎖）

1. 管理員再按「檢查隱藏舊動作」，可看到會員完成狀態。
2. 未完成前「匯出待刪除清單」按鈕鎖定，無法提前刪定義。
3. 完成後匯出 `legacy-cleanup-delete-list.json`，再由後續步驟從靜態
   catalog shards 與 Firestore 公用庫刪除這些舊定義（含「保留」者，
   其定義已在私有共享區，她仍看得到；管理員本來就不顯示）。

### Rules

除 `memberSharedExercises` 外，還要在 Console 加入
`memberMigrations/legacy-cleanup-v1` 與
`memberMigrations/legacy-cleanup-v1-status` 兩個 match
（見 `firestore.rules`，佔位符只在 Console 替換）。
