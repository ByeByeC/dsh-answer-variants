# Answer Variants for DeepSeek Harness

[中文](README.md) · [Download rc.8](https://github.com/ByeByeC/dsh-answer-variants/releases/tag/v0.1.0-rc.8) · [Report an issue](https://github.com/ByeByeC/dsh-answer-variants/issues)

**Revise answer** creates a new text version without running tools again. **Answer versions** lets you switch back and continue either conversation. **Rerun turn** executes the original task again after confirmation and can repeat tool calls.

<img src="assets/hero.png" width="880" alt="A short event invitation with version controls below the answer">

## Install the preview

For DSH `0.2.2-rc.5` or `0.2.1-rc.5`, open Plugins → Add plugin, enter the following spec, review the source and restart DSH. The repository includes the compiled host.

```text
github:ByeByeC/dsh-answer-variants#v0.1.0-rc.8
```

Alternatively, [download the archive](https://github.com/ByeByeC/dsh-answer-variants/releases/download/v0.1.0-rc.8/byebyec-dsh-answer-variants-0.1.0-rc.8.tgz) and run this command in its directory. Replace `desktop` with `web` for the Web profile.

```sh
dsh plugin --profile desktop add ./byebyec-dsh-answer-variants-0.1.0-rc.8.tgz
```

If you have the local development package installed, back up your data and disable the old package before enabling this one. Both use the same data directory.

## Try it

Write an invitation for a Saturday stargazing meetup. Keep the detailed version for email and choose a concise style for chat. DSH switches to the new page first and then streams the text. Click the version counter to open the original, or continue the shorter version with a follow-up. Each keeps its own later messages.

![Revision in the actual DSH interface](assets/rewrite.gif)
![Switching versions and continuing a conversation](assets/switch.gif)

Recorded on macOS Apple Silicon in an isolated Web profile using fictional text and a local mock model. Other platforms and native desktop windows need further testing.

- Click a quick style to start immediately, or type instructions and press Enter. Shift + Enter inserts a newline. Only an explicit default changes future selections.
- Only the last completed text answer to one text input can be revised. Earlier versions remain selectable. Switching can drop unsent attachments after a warning.
- The configured model receives the question, answer and revision instructions. Usage charges may apply. Review changes to facts and code. Switching does not undo file writes or external actions.
- The plugin stores prompts and version metadata locally under `~/.dsh/answer-variants`. DSH stores the actual sessions. On older hosts, temporary rerun guidance may enter a compacted summary. Avoid secrets.
- To uninstall, remove `@byebyec/dsh-answer-variants` from the profile and restart. This leaves saved data in place.

Build with Node 24 using `npm ci --ignore-scripts`, `npm run typecheck`, `npm test`, `npm run build` and `npm pack`. Commit updated `lib/` files with host changes.

[MIT license](LICENSE) · [Credits](NOTICE.md)
