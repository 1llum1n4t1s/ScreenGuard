# Firefox AMO 対応

`src/` は Chrome と共有し、`manifest.firefox.json` と background.js のランタイム分岐だけで両対応する。別ソースツリーや strip マーカーは持たない。ビルドはコピーのみ（バンドル・minify なし）で、`scripts/build-firefox.js` が `firefox-build/` を作る。

## ブラウザ差

- Chrome は Service Worker で `importScripts` が `ui-localizer.js` と `actions.js` を読む。Firefox は `background.scripts` が同じ順で先に読み込むため、background.js は `typeof importScripts === "function"` のときだけ `importScripts` を呼ぶ。
- popup.html のフッターに `firefox-data-consent` を付け、お問い合わせ送信時に Firefox の `data_collection` 許可を尋ねる（Chrome では何もしない）。
- 移植できない機能はない（`sidePanel`・`offscreen`・`tabGroups`・`debugger` は使っていない）。ページ注入や広域ホスト権限は追加しない。

## manifest.firefox.json の不変条件

- `background` は `scripts` 配列のみ（Firefox MV3 は `service_worker` 非対応）。`service_worker` キーは書かない。
- `browser_specific_settings.gecko.strict_min_version` は **`142.0`**（`data_collection_permissions` の導入版）。
- gecko id は本拡張専用の UUID `{dc75b7e9-672a-4880-972f-3d01db64d191}`（他拡張と共有しない）。
- `data_collection_permissions` は `required: ["none"]`、`optional` に `personallyIdentifyingInfo` / `authenticationInfo` / `personalCommunications` / `technicalAndInteraction`（お問い合わせ送信時だけ送る内容。根拠は docs/privacy-policy.md）。
- version は `manifest.json` と `package.json` に一致させる（`build-firefox.js` と CI がタグ名を含めて照合する）。

## 初回 AMO 登録

AMO slug: `screen-curtain`（2026-12-12 に API で初回登録済み、AMO ID 3162612）。

初回は https://addons.mozilla.org/developers/ の「Submit a New Add-on」から、検証済み Firefox XPI をアップロードして登録する。GUID は `{dc75b7e9-672a-4880-972f-3d01db64d191}` を維持し、categories は `privacy-security`、license は MIT とする。PowerShell publisher（`scripts/Publish-Amo.ps1`）は登録済み GUID への新 version 提出専用で、未登録の 404 では停止する。初回完了後は CI の `publish-firefox` job が新 version の提出を担う（secrets は `AMO_JWT_ISSUER` / `AMO_JWT_SECRET`）。人手レビューの承認・公開は CI 成功と区別する。

## 検証

```powershell
bun --bun run generate-icons
bun scripts/build-firefox.js
bun --bun run web-ext lint --source-dir=firefox-build
```

`scripts/Test-PublishAmo.ps1` と `scripts/Test-FirefoxArchive.ps1` は `-WorkDirectory <絶対パス>` で publisher とアーカイブ作成の単体検証ができる。

## 掲載情報の更新

AMO の掲載情報の更新は公開依頼時のみ、Edictora の `amo` で行う（手順は vava Skill の Firefox AMO 節）。対象と正本は `%APPDATA%\Edictora\config.json` の `amoAddons` にある `screen-curtain` の設定で、公開前に `edictora_amo_diff`（`edictora amo diff --item 'screen-curtain'`）で差分を確認する。`push` は下書きがなく即公開されうる。

掲載文の正本は `webstore/store-listing.firefox.{ja,en}.txt`。`■` 見出しと末尾の `=== END ===` は抽出範囲の目印なので形を変えない。スクリーンショットはこの設定の対象外で、AMO Developer Hub から手動でアップロードする。

英語のプライバシーポリシーはこのリポジトリに無い（公開 URL は https://privacy.kagayoi.com/screenguard）。
