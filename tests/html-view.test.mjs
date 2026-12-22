import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { compare } from "../core/compare.mjs";
import { createHtmlReport, htmlReport } from "../core/html-report.mjs";
import { decompileNotice } from "../core/language.mjs";

function script(html) {
  const matches = [
    ...html.matchAll(/<script type="text\/javascript">([\s\S]*?)<\/script>/g),
  ];
  assert.equal(matches.length, 1);
  const source = matches[0][1];
  const hash = createHash("sha256").update(source).digest("base64");
  assert.ok(html.includes(`script-src 'sha256-${hash}'`));
  assert.doesNotMatch(source, /innerHTML|document\.write|fetch\(|eval\(/);
  return source;
}

test("HTML navigation uses one fixed hash-pinned script and preserves printable, escaped side-by-side content", async () => {
  const report = await compare({
    mode: "text",
    left: "context\nleft\ndeleted\nend",
    right: "context\n</script><img src=x>\nend",
  });
  const original = htmlReport(report);
  assert.doesNotMatch(original, /確認者|class="stats"|contenteditable=/);
  assert.match(original, /<td>1<\/td><td>context<\/td>/);
  const html = htmlReport({
    ...report,
    reviewColumns: true,
    summaryRow: true,
    changesOnly: true,
  });
  assert.equal(script(html), script(original));
  assert.match(html, /class="map" role="slider"/);
  assert.match(html, /class="prev".*上一处差异/);
  assert.match(html, /class="next".*下一处差异/);
  assert.doesNotMatch(html, /context|<img/);
  assert.match(
    html,
    /<td>2<\/td><td>left<\/td><td>2<\/td><td>&lt;\/script&gt;&lt;img src=x&gt;/,
  );
  assert.match(html, /<td>3<\/td><td>deleted<\/td><td class="gap">/);
  assert.equal(html.match(/確認者.*確認結果.*確認コメント/g).length, 2);
  assert.equal(html.match(/contenteditable="plaintext-only"/g).length, 9);
  assert.equal(html.match(/class="stats">统计/g).length, 2);
  assert.match(html, /不会自动保存/);
});

test("per-file HTML puts the chosen decompiler notice immediately above source without changing line numbers", async () => {
  const report = await compare({
    mode: "text",
    left: "pkg\nold",
    right: "pkg\nnew",
  });
  const item = report.items[0];
  item.type = "class";
  item.details.note = "previous-decompiler-note";
  for (const language of ["ja", "zh"]) {
    const doc = createHtmlReport(
      {
        ...report,
        language,
        changesOnly: true,
        reviewColumns: true,
        summaryRow: true,
      },
      { index: "list.html", folder: "pages" },
    );
    const { content } = doc.add(item, 0);
    const index = doc.finish();
    script(content);
    assert.ok(
      content.includes(
        `${decompileNotice(language)}</th></tr></thead><tbody><tr class="changed"><td>2</td><td>old</td>`,
      ),
    );
    assert.doesNotMatch(content, /previous-decompiler-note/);
    assert.match(content, /href="\.\.\/list.html#entry-0"/);
    assert.match(index, /href="pages\/file-00001.html"/);
    assert.doesNotMatch(index, /<script /);
    for (const page of [index, content]) {
      assert.match(page, /確認者.*確認結果.*確認コメント/);
      assert.match(
        page,
        language === "ja" ? /class="stats">集計/ : /class="stats">统计/,
      );
      assert.ok(
        page.includes(
          language === "ja" ? "自動保存されません" : "不会自动保存",
        ),
      );
    }
  }
});

test("Japanese navigation and review labels leave source, filenames and the CSP-pinned script untouched", async () => {
  const report = await compare({
    mode: "text",
    left: "状态\n左侧文本",
    right: "状态\n右侧文本",
  });
  const original = htmlReport(report);
  const ja = htmlReport({
    ...report,
    language: "ja",
    reviewColumns: true,
    summaryRow: true,
  });
  assert.equal(script(ja), script(original));
  assert.match(ja, /<html lang="ja">/);
  assert.match(ja, /テキスト比較/);
  assert.match(ja, /差分一覧に戻る/);
  assert.match(ja, /class="next".*次の差分/);
  assert.match(ja, /class="prev".*前の差分/);
  assert.match(ja, /差分ナビ/);
  assert.match(ja, /差分位置/);
  assert.match(ja, /自動保存されません/);
  assert.doesNotMatch(
    ja,
    /差分导航|文件差分一览|文本比较|返回一览|比较规则|不会自动保存/,
  );
  assert.match(ja, /<td>状态<\/td>/);
  assert.match(ja, /<td>左侧文本<\/td>/);
  assert.match(ja, /<td>右侧文本<\/td>/);
  assert.equal(htmlReport({ ...report, language: "zh" }), original);
  const item = {
    ...report.items[0],
    path: "文本比较",
    leftPath: "状态",
    rightPath: "说明",
  };
  const files = htmlReport({
    ...report,
    items: [item],
    mode: "files",
    language: "ja",
  });
  assert.ok(files.includes('href="#file-0">文本比较</a>'));
  assert.match(files, /　状态<\/th>.*　说明<\/th>/);
});

test("a Java detail header keeps a separate warning when original bytes differ", async () => {
  const report = await compare({
    mode: "text",
    left: "class Example {}",
    right: "class Example {}",
  });
  const item = report.items[0];
  item.type = "class";
  item.details.note =
    "Java 反编译 · Vineflower · 只读，行号对应生成的 Java 文本。按当前规则文本一致，但原始字节不同。";
  for (const language of ["zh", "ja"]) {
    const { content } = createHtmlReport(
      { ...report, language },
      { folder: "details", index: "index.html" },
    ).add(item, 0);
    assert.equal(content.match(/Vineflower/g).length, 1);
    assert.match(
      content,
      language === "ja" ? /元のバイト列は異なります/ : /原始字节不同/,
    );
  }
});
