import assert from "node:assert/strict";
import test from "node:test";
import { markdownImageDomains, scanMarkdownImages } from "../src/shared/markdownImages.js";

const sha = "a".repeat(64);
test("Markdown image inventory resolves inline, nested labels, reference forms and escaped destinations", () => {
  const text = '# Source\n![a [nested] label](<pictures/a b.png> "title")\n![second](photo\\(1\\).jpg)\n![x][PHOTO]\n![Photo][]\n![Photo]\n\n[photo]: assets/photo.png "title"\n[ordinary](other.png)\n';
  const inventory = scanMarkdownImages(text, sha);
  assert.deepEqual(inventory.images.map(image => image.references[0]!.value), ["pictures/a b.png", "photo(1).jpg", "assets/photo.png", "assets/photo.png", "assets/photo.png"]);
  assert.deepEqual(inventory.images.map(image => image.line), [2, 3, 4, 5, 6]);
  assert.equal(new Set(inventory.images.map(image => image.id)).size, 5);
  assert.deepEqual(scanMarkdownImages(text, sha), inventory);
  assert.notEqual(scanMarkdownImages(text, "b".repeat(64)).images[0]!.id, inventory.images[0]!.id);
});

test("literal code, escaped image syntax, comments and raw text HTML do not create visual obligations", () => {
  const text = '\\![escaped](one.png)\n`![code](two.png)`\n\n```md\n![fenced](three.png)\n```\n\n    ![indented](four.png)\n\n<!-- ![comment](five.png) -->\n<script>"<img src=script.png>"</script>\n<pre><img src=pre.png></pre>\n![actual](actual.png)';
  assert.deepEqual(scanMarkdownImages(text, sha).images.map(image => image.references[0]!.value), ["actual.png"]);
});

test("embedded HTML retains quoted attributes, srcset choices, input images and SVG image references without fetching", () => {
  const text = '<picture><source srcset="large.png 2x, small.png 1x"><img alt="a > b" src="a&amp;b.png"></picture>\n<input type="text" src="not-image.png"><input type=image src=input.png>\n<svg><image href="other.jpg"/></svg>\n<img alt="missing source">';
  const images = scanMarkdownImages(text, sha).images;
  assert.equal(images.length, 5);
  assert.deepEqual(images[0]!.references.map(ref => ref.attribute), ["srcset"]);
  assert.equal(images[1]!.references[0]!.value, "a&b.png");
  assert.equal(images[2]!.references[0]!.value, "input.png");
  assert.equal(images[3]!.references[0]!.value, "other.jpg");
  assert.deepEqual(images[4]!.references, []);
});

test("long inline data stays bounded and repeated image bytes never share occurrence decisions", () => {
  const text = `![inline](data:image/png;base64,${"A".repeat(2000)})\n![same](shared.png) ![same](shared.png)`;
  const { images, domains } = markdownImageDomains(text, sha);
  assert.equal(images[0]!.references[0]!.value.length, 1000);
  assert.equal(images[0]!.references[0]!.truncated, true);
  assert.equal(new Set(domains.map(item => item.id)).size, 3);
  assert.ok(domains.every(item => item.status === "pending" && item.completionRequired));
  assert.ok(markdownImageDomains("<canvas></canvas>", sha).otherEmbeddedContent);
});

test("image paragraphs inside lists remain visible while nested code and escaped HTML stay literal", () => {
  const text = '- List paragraph\n\n    ![inside](inside.png)\n\n        ![code](code.png)\n\nOutside\n\\<img src="escaped.png">\n![bad][bad]\n[bad]: target.png invalid trailing words';
  assert.deepEqual(scanMarkdownImages(text, sha).images.map(image => image.references[0]!.value), ["inside.png"]);
});
