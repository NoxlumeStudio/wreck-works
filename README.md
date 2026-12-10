# インチキ解体業者 / WRECK WORKS

道具を置いて、崩し方を考える。全6章・15の現場に挑む2D物理解体パズル。  
単一のコードベースで **ブラウザ版（GitHub Pages）** と **PWAアプリ版（PC / Android / iPhone / iPad）** の両方を提供します。

---

## ローカル起動・ビルド

```bash
npm install
npm run build   # PWAバージョン番号とキャッシュ対象一覧を自動更新
npm run dev     # http://localhost:3000 で起動
npm run lint    # JS構文チェック
```

---

## PWA（Progressive Web App）仕様

### 主要ファイル

| ファイル | 役割 |
| --- | --- |
| `manifest.webmanifest` | ルートWeb App Manifest（相対パス `./` でGitHub Pagesサブディレクトリ対応、`id: "./"`, `scope: "./"`, `display: "standalone"`, `orientation: "landscape"`） |
| `sw.js` | 当該ゲーム専用スコープのService Worker（キャッシュ名 `wreck-works-pwa-cache-v<version>`、オフライン起動、安全な自動更新） |
| `pwa-version.json` | ビルド時に自動生成されるバージョン情報・キャッシュ対象リスト |
| `scripts/generate-pwa-manifest.mjs` | 全ファイル内容からハッシュを自動算出し、`pwa-version.json` と `sw.js` のプリキャッシュ設定を更新するスクリプト |
| `assets/pwa-manager.js` | インストールUI・自動アップデート検知／安全な適用・オフライン通知・セーブデータ書き出し／読み込み |
| `assets/pwa-ui.css` | インストールボタン・更新通知バナー・縦画面案内オーバーレイ等のスタイル |
| `assets/viewport-scale.js` | 16:9統一スケーリング、ブラウザ版／PWA版の自動判別、スマホPWAの横画面・全画面制御 |
| `assets/icon-*.png` | `180x180`（iOS）、`192x192` / `512x512`（`any`）、`icon-maskable-192.png` / `icon-maskable-512.png`（`maskable`） |

### 画面制御（ブラウザ版とPWA版の切り分け）

- **PCブラウザ版 / PC PWA版 / 対応スマホブラウザ版**: 既存のフルスクリーン切り替えボタン（タイトル画面・ゲーム内ドック・設定）を維持します。
- **スマホPWA版（ホーム画面から起動）**:
  - 原則として横画面・全画面表示を標準とします。
  - 対応環境では `screen.orientation.lock("landscape")` を試行し、非対応環境（iOS等）では縦画面時に「端末を横向きにしてください」案内を表示します。
  - フルスクリーン切り替えボタンを自動的に非表示とし、余白を残さずUIを整列します。
- **セーフエリア・タッチ最適化**: `env(safe-area-inset-*)` によりノッチやホームバーを回避し、`touch-action` とジェスチャー制御で意図しないズームやスクロールを防ぎます。バックグラウンド移行時は解体シミュレーションと音声を安全に一時停止します。

### 自動アップデートとキャッシュ分離

- Service Workerは `updateViaCache: "none"` で登録され、起動時・オンライン復帰時・バックグラウンド復帰時・設定画面の「更新を確認」から最新版を検知します。
- 新バージョンの全アセットを新しいバージョン別キャッシュ（`wreck-works-pwa-cache-v<新バージョン>`）へ完全にダウンロードし終えるまで待機します。途中で失敗しても旧キャッシュが維持され、プログラムと素材の不整合は起きません。
- **プレイ中は強制リロードしません**。タイトル画面などの安全なタイミングでのみ「新しいバージョンがあります／今すぐ更新」バナーを表示し、適用後に旧キャッシュのみを削除します。
- キャッシュ削除対象は `wreck-works-pwa-cache-` で始まるキャッシュに厳格に限定しており、同じ `github.io` ドメイン上の他作品のキャッシュやデータには干渉しません。

### セーブデータの保護と引き継ぎ

- 進行状況（IndexedDB `wreck-works-progress`）および設定・言語・既読ストーリー・音量（`localStorage` の `wreck-works-*` / `inchiki_kaitai_*`）はキャッシュストレージとは完全に分離されており、PWA更新やキャッシュ削除で消えません。
- **iOS / iPadOSの制約**: iPhone・iPadではSafariとホーム画面から起動したPWAでストレージが別々に管理されます。設定画面の「**アプリ・データ管理 → セーブデータ引き継ぎ（書き出し／読み込み）**」からJSONファイルで移行できます。

---

## 今後の開発・GitHub Pages更新手順

プログラム、画像（`game-art/`、`story/`）、スタイル、音楽・効果音を追加・修正した際は、**公開前に以下を実行するだけ**でブラウザ版・PWA版の両方に最新版が反映されます。

```bash
npm run build
npm run lint
```

1. `npm run build` が `index.html`・`assets/`・`game-art/`・`story/` の全ファイルを走査し、内容ハッシュ付きの新しいバージョンを `pwa-version.json` と `sw.js` に自動反映します。
2. 変更ファイル（更新された `sw.js`・`pwa-version.json` を含む）をそのまま GitHub Pages にプッシュ／公開します。
3. すでにインストール済みのPWAは、次回オンライン起動時（またはバックグラウンド復帰時）に更新を自動検知し、再インストールなしで最新版へ更新できます。
