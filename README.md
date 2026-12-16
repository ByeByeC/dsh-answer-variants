# Answer Variants for DeepSeek Harness

[![npm next](https://img.shields.io/npm/v/@byebyec/dsh-answer-variants/next)](https://www.npmjs.com/package/@byebyec/dsh-answer-variants?activeTab=versions) [![npm downloads](https://img.shields.io/npm/dm/@byebyec/dsh-answer-variants)](https://www.npmjs.com/package/@byebyec/dsh-answer-variants) [![Check plugin](https://github.com/ByeByeC/dsh-answer-variants/actions/workflows/checks.yml/badge.svg?branch=main)](https://github.com/ByeByeC/dsh-answer-variants/actions/workflows/checks.yml)

[简体中文](https://github.com/ByeByeC/dsh-answer-variants/blob/main/README.zh-CN.md) · [Download rc.12](https://github.com/ByeByeC/dsh-answer-variants/releases/tag/v0.1.0-rc.12) · [Report an issue](https://github.com/ByeByeC/dsh-answer-variants/issues)

Turn a long email into a two-line chat message and keep both drafts. In DeepSeek Harness, choose **Revise answer → Brief**. The new text streams into a separate version without rerunning tools. Switch back to either draft to pick up its conversation.

**Rerun turn** runs the original task again. It asks for confirmation because tools may run again.

<img src="assets/en/hero.png" width="880" alt="A short event invitation with version controls below the answer">

## Install the preview

Supports DSH `0.3.0-rc.2`, `0.2.2-rc.5` and `0.2.1-rc.5`. Open Plugins → Add plugin, enter the following spec, review the source and restart DSH.

```text
@byebyec/dsh-answer-variants@next
```

To pin the preview, use `@byebyec/dsh-answer-variants@0.1.0-rc.12`. To install from GitHub, use `github:ByeByeC/dsh-answer-variants#v0.1.0-rc.12`.

Alternatively, [download the archive](https://github.com/ByeByeC/dsh-answer-variants/releases/download/v0.1.0-rc.12/byebyec-dsh-answer-variants-0.1.0-rc.12.tgz). Open the desktop app once to initialize its profile, quit it completely, then run this command in the download directory and restart the app. Replace `desktop` with `web` for the Web profile.

```sh
dsh plugin --profile desktop add ./byebyec-dsh-answer-variants-0.1.0-rc.12.tgz
```

If you have the local development package installed, back up your data and disable the old package before enabling this one. Both use the same data directory.

## Try it

Ask DSH to write an invitation for a stargazing meetup. Choose **Revise answer → Brief** to shorten it, or type your own instructions and press Enter.

![Revision in the actual DSH interface](assets/en/rewrite.gif)

Ask for a one-line announcement on the shorter version. Click **2/2** and choose **Original answer** to get the email back. Switch to the short version again to see your follow-up.

![Switching versions and continuing a conversation](assets/en/switch.gif)

Recorded on macOS Apple Silicon in an isolated Web profile using fictional text and a local mock model. Other platforms and native desktop windows need further testing.

<details>
<summary>Quick styles in light and dark mode</summary>

![Revision instructions and quick styles](assets/en/quick.png)
![Revision dialog in dark mode](assets/en/dark.png)
</details>

## Tips and limits

- Click a quick style to start immediately, or type instructions and press Enter. Shift + Enter inserts a newline. Save your own styles in **Style settings**. Choose **Set as default** to use a style in future conversations.
- Only the last completed text answer to one text input can be revised. Earlier versions remain selectable. Switching can drop unsent attachments after a warning.
- The configured model receives the question, answer and revision instructions. Usage charges may apply. Review changes to facts and code. Switching does not undo file writes or external actions.
- The plugin stores prompts and version metadata locally under `~/.dsh/answer-variants`. DSH stores the actual sessions. On older hosts, temporary rerun guidance may enter a compacted summary. Avoid secrets.
- To uninstall, remove `@byebyec/dsh-answer-variants` from the profile and restart. This leaves saved data in place.

[Compatibility, storage and backups](docs/compatibility.md)

## Development

Build with Node 24 using `npm ci --ignore-scripts`, `npm run typecheck`, `npm test`, `npm run build` and `npm pack`. Commit updated `lib/` files with host changes.

[MIT license](LICENSE) · [Credits](NOTICE.md)
