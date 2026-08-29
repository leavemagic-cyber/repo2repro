# Repo2Repro

**貼上會失敗的命令，拿回一個更小、而且仍然以同樣方式失敗的 repo。**

[English](README.md) · [AI advisor 協定](docs/ADVISOR_PROTOCOL.md) · [限制](docs/LIMITATIONS.md)

你已經找到真正的 bug，維護者卻要求 minimal reproduction，而專案裡有上千個檔案。Repo2Repro 會在可丟棄的副本裡處理這份苦工：

```sh
npx github:leavemagic-cyber/repo2repro --output ../issue-repro --match "Expected 2.*Received 3" -- npm test -- --run src/failing.test.ts
```

它會反覆嘗試刪除檔案與 npm 依賴；只有指定的失敗仍能重現時才接受。最後移除 `node_modules`、乾淨安裝，再次驗證縮減後的失敗。

> Repo2Repro 產出的是「經過驗證的縮小版重現專案」，不宣稱得到數學上的最小集合。

## 它實際證明什麼

每次執行時，Repo2Repro 會：

1. 把 Git 已追蹤與未忽略的未追蹤檔案複製到新目錄，絕不在原 repo 執行失敗命令。
2. 排除 Git 已忽略檔案，以及 `.env`、`.npmrc`、私鑰、credential JSON 等常見敏感路徑。
3. 先連續取得三次相同的非零失敗。預設要求正規化後的輸出完全相同；有時間、port 等雜訊時可用 `--match`。
4. 讓每一組候選刪檔、個別檔案及 npm 依賴都通過同一個失敗判定。
5. 可選擇讓任何 AI CLI 提出可能可刪的群組；AI 沒有特權，每項建議都必須通過判定。
6. 移除 `node_modules`、執行 `npm ci`，再連續重現三次。
7. 在結果中產生 `REPRO.md` 與 `repo2repro-report.json`，留下可查證的縮減紀錄。

## 和既有 reducer 的差別

[C-Reduce](https://github.com/csmith-project/creduce) 與 [Shrink Ray](https://github.com/DRMacIver/shrinkray) 是成熟的通用 reducer；當你已經有精心撰寫的 *interestingness test* 與可縮減測試案例時，它們很合適。

Repo2Repro 處理的是更前面、也更混亂的狀態：「這整個 npm repo 執行某命令就會壞。」它從重複失敗建立保守判定，同時縮減專案檔案與套件依賴，最後留下乾淨安裝的驗證證據。範圍比較窄，但開始成本更低。

## 安裝與使用

首版由 GitHub 發布：

```sh
npx github:leavemagic-cyber/repo2repro --help
```

請在 Git repo 根目錄執行，或指定 `--source`：

```sh
repo2repro --source ./my-app --output ../my-app-repro -- npm test -- --run tests/bug.test.ts
```

輸出目錄不可預先存在；工具不會覆寫它。

縮減可能需要時間：最壞上限大約是 `--max-attempts × --timeout`，再加上套件安裝時間。CLI 會逐次顯示接受或撤回的嘗試，不會讓長時間縮減看起來像當機。

`--` 後面必須是「可執行檔＋參數」，不是 shell 表達式；pipe、redirect、環境變數指定或複合命令請先包成 package script。命令會原樣寫進 `REPRO.md` 與 JSON report，絕對不要把 credential 放進命令參數。

### 怎麼指定「同一個錯誤」

若輸出穩定，直接使用預設的完整失敗指紋：

```sh
repo2repro --output ../repro -- npm test -- --run tests/bug.test.ts
```

自動指紋假設 Git 可見副本已包含抵達原 bug 所需的一切。如果偵測到被排除的敏感路徑檔案，Repo2Repro 會強制要求 `--match`，避免「缺少設定」錯誤偷偷取代真正問題；只要被忽略的執行期資料可能影響命令，也應使用 `--match`。

若輸出包含時間、port、順序或其他雜訊，請使用夠精準的正規表示式：

```sh
repo2repro --output ../repro --match "TypeError: Cannot read properties of undefined" -- npm test
```

不要只寫 `error`；不相關的錯誤也可能符合。最好同時包含失敗測試名稱與獨特錯誤訊息。

## 可選 AI advisor：不限供應商

核心不需要模型。若你本來就在用某個 AI CLI，可用 `--advisor-command` 讓它查看可丟棄副本並提出刪除群組：

```sh
repo2repro --output ../repro --advisor-command "my-repro-advisor" -- npm test
```

advisor 從 stdin 接收 JSON，並在 stdout 回傳嚴格 JSON。它可以接本機模型、雲端模型，也可以只是確定性程式。Repo2Repro 仍會逐項驗證，advisor 不能自行宣告成功。詳見[供應商中立協定](docs/ADVISOR_PROTOCOL.md)。

## 安全邊界

Repo2Repro 保護的是**原始 repo，不是整台電腦**：

- 失敗命令只在新建副本執行；每次嘗試後會清掉命令新增的檔案。
- 若命令修改或刪除既有專案檔案，工具會失敗，不把污染過的結果算成成功。
- npm lifecycle scripts 預設關閉，只有明確加上 `--allow-scripts` 才會執行。
- 縮減前後會比對來源清單雜湊；執行期間來源若被改動，就不產出結果。
- 絕不覆寫既有輸出目錄。

**它不是 sandbox。** 命令與可選 advisor 仍擁有你的使用者權限與網路能力，不要拿它執行不可信命令。它也無法證明普通的已追蹤程式檔沒有秘密；分享前仍應執行你原本使用的 secret scanner。

## v0.1 範圍

- Git repo 根目錄
- 含 `package.json` 的 JavaScript／TypeScript 專案
- npm 安裝與依賴縮減
- 可穩定重複的命令列失敗
- Node.js 20 以上

目前不支援 pnpm、Yarn、symbolic link、Git submodule、會改寫既有專案檔的命令、GUI 問題、需要登入的流程、偶發網路錯誤或硬體限定問題。完整邊界見[限制文件](docs/LIMITATIONS.md)。

## 開發

```sh
git clone https://github.com/leavemagic-cyber/repo2repro.git
cd repo2repro
npm test
npm run check
```

端對端測試會真的建立暫存 Git/npm 專案，刪掉無用原始碼與本地依賴，乾淨安裝後驗證原錯誤，並確認原 repo 與被忽略的 `.env` 完全未動。

如果你找到一個 Repo2Repro 無法在保留同一 bug 的前提下縮小的 repo，請先移除私密資訊，再附上產生的 report 開 issue。反例比稱讚更有用。
