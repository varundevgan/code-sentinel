const { exec } = require("child_process");

const apiKey = "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789";
const password = "k3P9aL2mQ8vR4tY7wX1z";

function render(el, name, html) {
  el.innerHTML = html;
  document.write(html);
  eval(name);
  exec("ls " + name);
  return new Function("return 1")();
}

module.exports = { render, apiKey, password };
