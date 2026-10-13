// Synthetic binary Outlook fixtures. Requires the existing Email Reader dev
// dependencies only when regenerating; CI consumes the checked-in MSG bytes.
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const dependency = createRequire(path.resolve(__dirname, '../../vendor/email-reader/package.json'));
const { burn } = dependency('@kenjiuno/msgreader/lib/Burner');
function message(html, attachments) {
  const entries = [{ name: 'Root Entry', type: 5, length: 0, children: [] }];
  function stream(parent, tag, bytes) {
    const data = Uint8Array.from(bytes); // Burner expects an owned zero-offset buffer.
    const index = entries.length;
    entries.push({name:'__substg1.0_' + tag, type:2, length:data.length, binaryProvider:() => data});
    entries[parent].children.push(index);
  }
  const text = (parent, tag, value) => stream(parent, tag + '001F', Buffer.from(value + '\0', 'utf16le'));
  text(0, '0037', 'בדיקת מייל — synthetic');
  text(0, '0C1A', 'שולח בדיקה');
  text(0, '0C1F', 'sender@example.invalid');
  if (html) stream(0, '10130102', Buffer.from(html));
  else text(0, '1000', 'גוף ההודעה\r\nAmount -125.75; rate 17.5%.');
  for (const [i, attachment] of attachments.entries()) {
    const parent=entries.length;
    entries[0].children.push(parent);
    entries.push({name:'__attach_version1.0_#' + i.toString(16).padStart(8,'0'),type:1,length:0,children:[]});
    text(parent, '3707', attachment.name);
    text(parent, '370E', attachment.mime || 'text/plain');
    if (attachment.cid) text(parent, '3712', attachment.cid);
    stream(parent, '37010102', attachment.data);
  }
  return Buffer.from(burn(entries));
}
const basic = message(null, [
  {name:'../צרופה.txt',data:Buffer.from('תוכן צרופה ראשונה\n17.5%')},
  {name:'../צרופה.txt',data:Buffer.from('Second attachment -125.75')},
]);
fs.writeFileSync(path.join(__dirname,'email-basic.msg'),basic);
fs.writeFileSync(path.join(__dirname,'email-inline.msg'),message('<p>שלום <b>עולם</b></p><img src="cid:logo" alt="תמונה">',[
  {name:'image.png',mime:'image/png',cid:'logo',data:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=','base64')},
]));
fs.writeFileSync(path.join(__dirname,'email-nested.msg'),message(null,[{name:'attached.msg',mime:'application/vnd.ms-outlook',data:basic}]));
