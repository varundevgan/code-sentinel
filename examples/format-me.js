// Formatting and Fix all. Press F5 and choose "Try formatting and Fix all".
// That opens this file in the Extension Development Host, a second window.
// Run the command in that window, not in the window where you pressed F5.
//
// Command Palette: Code Sentinel: Format Document.
// That command formats this file with Prettier even when another formatter is
// the default. Shift+Alt+F uses VS Code's default formatter, which may be the
// built-in JavaScript formatter or a picker, so it can leave the file unchanged.
// This folder has no Prettier config, so Prettier's defaults apply:
// semicolons, double quotes, two-space indent, print width 80.
// Set codeSentinel.format.onSave to true and save to format on save.
// examples/with-prettier/sample.js follows that folder's config instead.
// examples/format_me.py is the Python file (Ruff formats Python; Prettier does not).
//
// Code Sentinel: Fix all problems in file turns == into === and removes the
// extra !! cast, in one undo. It does not rewrite the \a escape, because
// that ESLint item is a suggestion, not an automatic fix. notDefined stays.

function demo(count) {
const message = "hi\a"
if(!!count){
return message
}
if(count==0){
return message
}
return notDefined
}
