# render-hello-site

GitHubへのpushでRenderに自動デプロイされる、ビルド不要の静的サイトです。

## ファイル構成

- `index.html` — ページ本体
- `style.css` — スタイル(ダークモード/ライトモード対応)
- `app.js` — 東京時間の時計とクリックカウンター

## Renderの設定

- 種類: Static Site
- Build Command: `echo "no build"`
- Publish Directory: `./`
- Auto-Deploy: 有効
