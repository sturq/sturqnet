// node tools/build.js — glue app.html + src/*.js + template into one offline index.html
const fs = require('fs'), path = require('path'), R = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const js = `const TPL_B64 = "${R('tools/tpl.b64').trim()}";\n` + ['util', 'model', 'ios', 'cmds', 'show', 'net', 'host', 'pt', 'ui'].map(f => `// ==== ${f}.js\n` + R(`src/${f}.js`)).join('\n');
if (/<\/script/i.test(js)) throw new Error('</script inside the JS would end the inline script');
const html = R('app.html').replace('/*JS*/', () => js);
fs.writeFileSync(path.join(__dirname, '../index.html'), html);
console.log('index.html', (html.length / 1024).toFixed(0), 'KB');
