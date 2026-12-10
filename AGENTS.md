# AI Development Guidelines — インチキ解体業者 / WRECK WORKS

今後のAIによる改修・機能追加・素材差し替えにおいて、既存のゲーム仕様とPWA機能を確実に維持するための開発ルールです。

## 1. 必ず維持するアーキテクチャ方針

- **単一コードベース**: ブラウザ版とPWA版を分岐・別管理しない。静的サイトとして GitHub Pages（ルートおよび `/repo-name/` サブディレクトリ）で動作させる。
- **相対パス厳守**: `manifest.webmanifest`、`sw.js`、`index.html`、各種JS/CSSからのアセット参照は `./` 基準の相対パスを維持する（`/` 絶対パスにすると GitHub Pages サブディレクトリで破損する）。
- **既存ゲーム仕様の不変**: 物理演算、難易度、建物構造、道具性能、スコア・星条件、ストーリー、日英テキスト、16:9統一スケーリング（1280×720）を意図せず変更しない。

## 2. PWA関連の重要ファイルと責務

- `manifest.webmanifest`（および同期用 `assets/manifest.webmanifest`）:
  - `id: "./"`, `start_url: "./index.html"`, `scope: "./"`, `display: "standalone"`, `orientation: "landscape"` を維持する。
  - アイコンの `purpose` は `any`（`icon-192.png`, `icon-512.png`）と `maskable`（`icon-maskable-192.png`, `icon-maskable-512.png`）を分離したまま維持する。
- `sw.js`:
  - `// === AUTO-GENERATED PWA CONFIG START ===` 〜 `END` のブロックは `scripts/generate-pwa-manifest.mjs` が自動生成するため、手動編集しない。
  - キャッシュ接頭辞 `wreck-works-pwa-cache-` を変更・緩和しない。`activate` 時に削除してよいのは `key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME` のみ（同一ドメインの他作品キャッシュ保護）。
  - 既存のアクティブSWがある場合の更新では、`install` 内で無条件 `self.skipWaiting()` を呼ばない（プレイ中の中断防止）。
- `assets/pwa-manager.js` / `assets/pwa-ui.css`:
  - インストールUI（`#title-install-btn`, `#pwa-install-dialog`, 設定内アプリ欄）、安全な更新通知（`#pwa-update-banner`）、オフライン通知、セーブデータ書き出し／読み込み（`wreck-works-backup-v1`）を担当。
- `assets/viewport-scale.js`:
  - スマホPWA判定（`isSmartphonePWA()`）時はフルスクリーン切替ボタンを非表示にし、横画面ロック試行・縦画面案内オーバーレイ（`#pwa-portrait-overlay`）を表示する。
  - PCブラウザ・PC PWA・対応スマホブラウザではフルスクリーン切替ボタンを維持する。

## 3. セーブデータの保護ルール

以下のストレージ領域はキャッシュとは完全に分離されており、決して自動削除しないこと。

- **IndexedDB**: DB名 `wreck-works-progress`（ObjectStore: `jobs`）
- **localStorage**:
  - `wreck-works-*`（キャンペーン進行、最終ステージ、既読ストーリー、操作ガイド既読）
  - `inchiki_kaitai_*`（音声設定 `inchiki_kaitai_audio_v2`、表示・操作設定 `inchiki_kaitai_prefs_v1`、言語設定 `inchiki_kaitai_lang_v1`）

新しい保存キーを追加する場合は、`wreck-works-` または `inchiki_kaitai_` で始まる名前に統一すること（自動的にセーブデータ書き出し／読み込みの対象に含まれる）。

## 4. 変更後の必須コマンド

HTML / JS / CSS / 画像（`game-art/`, `story/`）を1ファイルでも追加・変更・削除した場合は、必ず以下を実行して `pwa-version.json` と `sw.js` を最新化すること。

```bash
npm run build
npm run lint
```
