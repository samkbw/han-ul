# Adding messages

- Use flat, descriptive camelCase keys such as `update:preparing`. Keep shared labels in `common`, AI and team events in `ai`, and other main-process errors, dialogs and tray text in `main`. Use the feature group for everything else. Put editor, AI task and Git text in `workspace`.
- Edit both locale files. Run `node src/shared/i18n/generate-types.mjs` from `app` after English changes to refresh typed keys and placeholders. An en or ko pack overrides individual messages in that locale. Only the selected pack is loaded, so other languages fall back to the original English text.
- Use `t('chat:welcome', { name })` for `{{name}}`. Keep placeholder names identical. Pass a numeric `count` for plurals. English uses `item_one` and `item_other`, Korean uses `item_other`. Call `t('chat:item', { count })`.
- Keep JSX sentences together with `<Trans i18nKey="chat:details" components={{ guide: <a href={url} /> }} />`. Use `<guide>…</guide>` in the message. Avoid names of void HTML elements such as `link`, because they cannot hold text. Keep URLs and handlers in code.
- For Korean particles, rephrase around variable names or select the particle by the final sound. Avoid appending a fixed particle to arbitrary names.
- Keep logs untranslated. Use IDs and state for behavior. Never branch on displayed text.
