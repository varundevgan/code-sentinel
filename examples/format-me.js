// Formatting and Fix all. Press F5 and choose "Try formatting and Fix all",
// or open this file in the Extension Development Host.
//
// Format Document (Shift+Alt+F) rewrites the spacing with Prettier.
// If the editor asks for a default formatter, choose Code Sentinel.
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
