# SOP：更新官方最新資料

給人／未來的 Claude Code session 照著跑的操作手冊。跟 `CONTEXT.md`（詞彙/概念）不同，這份純粹是「照順序執行什麼指令」。

## 什麼時候要跑這套流程

官方出新彈（新卡）或新增 Q&A 裁定時。平常不需要排程執行——目前整條 pipeline 是手動觸發，見 `docs/translation/CONTEXT.md`「新卡／新QA偵測」。

## 前置條件

```bash
pip install -r requirements.txt
```

（第一次在這台機器上跑才需要；已經裝過 `pytest` 可以跳過。）

**在哪裡跑**：公開 repo 本機資料夾常停在別的分支、工作區有別人未提交的改動，不要在裡面切分支。固定用 worktree `.claude/worktrees/card-update`（裡面留著 gitignore 的 `all_cards.json`、`qa_data.json`、`haikyuu_output/images/`，重用可省下載），每次先從最新 main 開新分支：

```bash
git fetch origin
git switch -c chore/official-update-YYYY-MM-DD origin/main
```

**Windows 要先設 UTF-8**：主控台預設 cp950，腳本一印日文就 `UnicodeEncodeError` 當掉（2027-01 實際碰到）。在同一個 shell 先設：

```bash
export PYTHONIOENCODING=utf-8 PYTHONUTF8=1      # Git Bash
$env:PYTHONIOENCODING='utf-8'; $env:PYTHONUTF8='1'   # PowerShell
```

## 步驟

### 1. 偵測官方是否有新卡，並更新 `all_cards.json`

```bash
python check_new_cards.py
```

- 打官方 API 第一頁比對宣告總數 vs 本地張數；沒差異就印「沒有新資料」結束（exit 0），不動任何檔案。
- 有差異才觸發全量重抓，並印出新增/下架的卡片 ID。
- 兩道安全檢查都過了才會覆寫 `haikyuu_output/all_cards.json`（覆寫前自動備份成 `.bak`）：
  - 抓到的張數不能少於官方宣告總數（否則判斷是抓取中途失敗，直接中止不寫檔）
  - 下架比例不能超過 30%（否則判斷是官方 API 暫時異常，直接中止不寫檔）
- 中止時 exit code 是 1，可以看 print 出來的 `[ERROR]` 訊息判斷原因。
- **印「沒有新資料」也不要整套結束**：那只代表卡片張數沒變，官方仍可能修訂或新增 Q&A，步驟 3b 一定要跑。

### 1b. 檢查官方欄位有沒有標錯

官方 API 偶爾會標錯卡片類別（2027-01：事件卡 HV-PR-101 被標成 CHARACTER）。標錯的話網站會把它當角色卡、卡名也查不到。檢查法：`category` 是 CHARACTER 但 `position` 是「-」的就可疑（自由球員發球值是「-」屬正常，看 position 不看數值）：

```bash
python -c "import json;[print(c['card_no'],c['image_end'],c['name']) for c in json.load(open('haikyuu_output/all_cards.json',encoding='utf-8')) if c['category']=='CHARACTER' and c['position'] in ('-','',None)]"
```

- 列出來的卡要打開 `images/` 的卡圖確認（卡圖右下印 EVENT 就是事件卡）。
- 確定標錯：在 `build_data.py` 的 `CATEGORY_FIXES`（key 是 card_no）加一筆並註明原因，以卡圖為準。不要改 `all_cards.json`，下次重抓會被蓋掉。

- 另外比對新舊 `all_cards.json`（`.bak` 是步驟 1 自動留的舊版）有沒有舊卡欄位被官方改過（例如繪師修正），有的話寫進 commit 訊息。

### 2. 補新卡的圖片／Excel

```bash
python run_download.py
```

- 讀步驟 1 產生的 `all_cards.json`，只下載本機還沒有的圖片（已存在的自動跳過），重新產生 Excel。
- 這一步不會重抓 `all_cards.json` 本身——那是步驟 1 的責任。
- 圖片會先存進 `haikyuu_output/images/`，接著自動同步複製到根目錄 `images/`（`sync_images_to_site()`，2026-08 新增）——網站（`index.html`/`game.html` 等）實際讀圖是走根目錄 `images/` 相對路徑，不是 `haikyuu_output/images/`，這一步沒做的話新卡在網站上會顯示不出來。

### 3. 補新卡的 Q&A 原文

```bash
python fetch_new_qa.py
```

- 自動比對 `all_cards.json` 有、`qa_data.json` 還沒有的 card_no，只抓這些，不動已經抓過的。
- **它抓不到既有卡的變動**：官方修訂裁定（會換新 id）、下架裁定、或替原本沒有 Q&A 的舊卡新增裁定，這支都看不到；步驟 4 的 `translate_qa_new.py` 也只翻 `qa_data_zh.json` 裡還沒有的卡。所以要再跑 3b。

### 3b. 全量比對既有 Q&A 有沒有被官方修訂／下架／新增

每次更新都要跑（就算步驟 1 說沒有新卡）。把全部卡號的 Q&A 重抓到暫存檔，跟網站實際用的 `qa_data_zh.json`（裡面有日文原文）比對，不動正式檔：

```bash
python -c "
import json
from haikyuu_downloader import fetch_qa_data
cards = json.load(open('haikyuu_output/all_cards.json', encoding='utf-8'))
json.dump(fetch_qa_data(cards), open('qa_fresh.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
"
python -c "
import json
new = json.load(open('qa_fresh.json', encoding='utf-8'))
zh  = json.load(open('haikyuu_output/qa_data_zh.json', encoding='utf-8'))
N = {(k, str(q['id'])): q for k, v in new.items() for q in v}
Z = {(k, str(q['id'])): q for k, v in zh.items() for q in v}
for k in sorted(set(N) - set(Z)): print('新增或修訂（新 id）', k, N[k]['date'], N[k]['question'][:60])
for k in sorted(set(Z) - set(N)): print('已不在官方（下架或被修訂取代）', k, Z[k]['date'], Z[k]['question'][:60])
for k in sorted(set(N) & set(Z)):
    if (N[k]['question'], N[k]['answer']) != (Z[k]['question'], Z[k]['answer']): print('同 id 文字被改', k)
print('官方', len(N), '筆 / 網站', len(Z), '筆')
"
```

- 抓 575 個卡號約 3～5 分鐘。`qa_fresh.json` 用完刪掉，不要 commit。
- 三類都沒印、兩邊筆數相同 → 往下走。
- 有差異時：
  1. 先把 `qa_fresh.json` 覆蓋成 `haikyuu_output/qa_data.json`（日文原文以官方最新為準）。
  2. 修訂（舊 id 消失、同一題出現新 id）：在 `qa_data_zh.json` 裡把那筆的 `id`／`date`／`question`／`answer` 換成新的，`question_zh`／`answer_zh` 只改官方改到的地方（2026-12 HV-P04-020／083 就是這樣改）。
  3. 下架：從 `qa_data_zh.json` 刪掉那筆。
  4. 新增在「`qa_data_zh.json` 已經有這張卡」的卡上：`translate_qa_new.py` 會跳過，要手動加一筆並翻譯。新增在完全沒有中文 Q&A 的卡上：步驟 4 會自動翻。
  5. commit 訊息寫出修訂／下架了哪幾筆。

### 4. 翻譯新增的 Q&A（增量，不影響已翻譯過的卡）

```bash
python translate_qa_new.py
```

- 自動算出「`qa_data.json` 有非空 QA、但 `qa_data_zh.json` 還沒有」的 card_no 清單，逐筆用 Google Translate 翻譯＋套用 `TERM_FIX` 術語修正表。
- 已經在 `qa_data_zh.json` 裡的卡（含手動修正過的）一律跳過，不會被覆蓋。
- 這支腳本會實際呼叫 Google Translate（`deep_translator`），每筆問答間有延遲，卡數多的話會跑比較久（見 `translate_qa.py` 檔頭註解實測數據）。

### 5.（有新回報的翻譯錯誤才需要）套用已知修正

```bash
python apply_qa_fixes.py
```

- 只有 `apply_qa_fixes.py` 裡的 `FIXES` 表有新條目（例如收到新的 GitHub issue 回報翻譯錯誤）才需要跑這步——例行更新官方資料不一定要執行。
- 用內容比對定位要修正的 QA 條目，已經套用過的會自動跳過（no-op），找不到匹配或匹配到多筆會直接報錯中止，不會誤改。

### 6. 特殊卡判定

```bash
python check_special_cards.py
```

- 首頁搜尋列打「特殊卡」找到的卡，是人工判定的結果，存在 `special_cards_data.py`。效果文字含「相手」的卡號都要有一筆判定（算或不算都要記）。
- 印「特殊卡判定齊全（N 筆）」就往下走。
- 列出未判定卡號（附卡名與日文效果文字）、exit 1 時：照 [SPECIAL_CARDS.md](SPECIAL_CARDS.md) 的準則逐張判，在 `special_cards_data.py` 各加一筆，重跑到通過為止。
- 印「[提醒]」列出過期條目（表裡有、資料裡已不存在或已不含「相手」）時 exit 仍是 0：確認是官方下架或改文字後，把那幾筆移除或重判。

### 7. 建置網站實際載入的資料

```bash
python build_data.py
```

- 讀 `all_cards.json`＋`qa_data_zh.json`＋`name_zh_data.py`＋`special_cards_data.py`＋`official_terms.json`，套用 `translate_skill()`／`clean_qa_text()` 規則鏈，輸出 `cards_data.js`／`cards_zh.json`。
- 這是網站實際會載入的檔案，`cards_data.js` 有進版控，`cards_zh.json` 沒有（見根目錄 `.gitignore`）。
- **看輸出的「name_zh 查無翻譯」清單**：雙人組合卡（如「日向・影山」）本來就沒有，正常；但**事件卡**出現在清單裡就是漏了，網站卡名會空白——在 `name_zh_data.py` 最後加一筆（`kind: "quote"`、`status: "medium"`，note 寫卡號、卡包、新增日期、直譯或意譯；格式照檔案最後幾筆），重跑 `build_data.py`。
- **逐張看新卡的 `skill_zh`**（在 `cards_zh.json`）：`check_translations.js` 只抓假名殘留，抓不到語意錯或句型跟舊卡不一致。每個日文句型去 `cards_zh.json` 找舊卡同句型的譯法對照；要改的用 `MANUAL_OVERRIDES`（key 是 image_file）整段覆蓋並註明原因。「疑似ユース」「オープン攻撃」這類特性名／事件名照站內慣例保留日文，不算錯。

### 8. 品質檢查

```bash
node check_translations.js
pytest
```

- `check_translations.js`：假名/片假名殘留掃描 + 官方術語一致性檢查（含 QA 文字），抓「規則沒命中、整段還是日文」或用詞跟站內慣例不符的漏翻；現在抓到問題會直接 exit 1，不是只印出來。
- `pytest`：跑現有的回歸測試套件（`translate_skill()`/`clean_qa_text()` 規則鏈、新卡/新QA偵測決策、QA 修正比對邏輯），確認這次資料更新沒有連帶跑出程式邏輯層級的問題。**也包含一個靜態掃描 `build_data.py` 原始碼本身的安全網測試**（`test_build_data_source_has_no_hardcoded_name_replacements`）：找有沒有任何已登記在 `name_zh_data.py` 裡的角色/台詞譯名被寫死翻譯、繞過查表機制——這是 2026-08 修「灰羽リエーフ」等 3 筆歷史譯名分歧時新增的，往後同款問題會在這裡自動被抓到，見 `docs/translation/CONTEXT.md`「譯名單一真相來源」。

### 9. Commit + push

`cards_data.js`、`special_cards_data.py`、`haikyuu_output/qa_data_zh.json`、以及根目錄 `images/` 底下新增的卡圖都要進版控（`all_cards.json`/`qa_data.json`/`cards_zh.json`/`haikyuu_output/images/` 是可以從官方 API 重建的可拋棄資料，維持 gitignore 不動；`qa_data_zh.json` 混有人工審核修正、無法重建，見 `docs/adr/0005`；根目錄 `images/` 是網站實際讀圖的位置，步驟 2 的 `sync_images_to_site()` 已經把新卡圖同步過去，這裡只是要把新增的檔案 `git add` 進去）。

這次有改到的 `build_data.py`（`MANUAL_OVERRIDES`／`CATEGORY_FIXES`／`PRODUCT_LABELS`）、`name_zh_data.py` 也要一起加。

推之前先確認 `cards_data.js` 只多了新卡、舊卡沒有被意外改動（`git show origin/main:cards_data.js` 取舊版，用 image_file 比對兩邊每張卡）。有舊卡變動要查出原因再推。

```bash
git add cards_data.js special_cards_data.py haikyuu_output/qa_data_zh.json images/ build_data.py name_zh_data.py
git commit -m "feat(cards): 官方新卡 N 張（卡號範圍、卡包名）"
git fetch origin && git rebase origin/main
git push origin HEAD:main
```

- 直接推 main、不開 PR（例行資料更新的慣例）。main 常有排程自動 commit（賽程、影片），所以推之前先 rebase。
- 推完約 1 分鐘 GitHub Pages 會部署；`gh run list --repo Weilun2022/haikyuu-cards --limit 3` 看「pages build and deployment」是 success，再到線上 `cards_data.js` 搜新卡號確認。

第一次把 `qa_data_zh.json` 加進版控時要用 `git add -f haikyuu_output/qa_data_zh.json`（`.gitignore` 對 `*.json` 是 blanket 排除）；加過一次之後 git 就會正常追蹤，之後不用再加 `-f`。

## 遇到問題時

- `check_new_cards.py` 印 `[ERROR]` 中止：看訊息判斷是「抓取不完整」還是「下架比例異常」，重跑一次通常就好（暫時性 API 問題）；如果重跑還是一樣，才需要人工檢查官方頁面是不是真的改版了。
- `translate_qa_new.py` 翻譯結果出現「翻譯失敗」字樣：Google Translate 那次呼叫失敗，腳本會繼續跑完其他卡，跑完後手動針對失敗的卡再跑一次，或直接編輯 `qa_data_zh.json` 對應欄位。
- 翻譯用詞系統性錯誤（同一種誤譯出現在很多張卡）：改 `translate_qa.py` 的 `TERM_FIX` 表，不要一張一張手改 `qa_data_zh.json`；個別卡的裁定文字邏輯性翻錯才用 `apply_qa_fixes.py`。
- `pytest` 在 `test_build_data_source_has_no_hardcoded_name_replacements` 失敗：代表 `build_data.py` 裡有某個已登記在 `name_zh_data.py` 的角色/台詞名字被寫死翻譯、沒透過查表機制——錯誤訊息會指出是哪一行、對應哪個日文詞，改成呼叫 `_apply_confirmed_name_zh()`（全文掃描，需要 `status: confirmed`）或 `_name_zh_value(jp, fallback)`（個別鎖定，不看 status），不要留著寫死字面量。`MANUAL_OVERRIDES` 裡的個別條目不在這個測試掃描範圍內，要另外人工核對是否跟 `name_zh_data.py` 一致。
- `check_special_cards.py` 列出的新卡拿不準算不算特殊卡：不要硬判，列出來問維護者。真的要先上線，可以先不判——`build_data.py` 遇到未判定只會印 `[WARN]`、照常產出，那幾張新卡暫時搜不到「特殊卡」，之後補判定再重建即可。
- 更多細節（規則鏈怎麼運作、各種例外情況）見 `docs/translation/CONTEXT.md`。
