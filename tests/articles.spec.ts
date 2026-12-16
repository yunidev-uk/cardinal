import { test, expect, type Page } from '@playwright/test'
import { build } from 'esbuild'
import type { extractArticle } from '../src/article'

// Synthetic markup keeps site regressions reproducible without a network,
// downloaded article text or a speech account.
let extractor: string
test.beforeAll(async () => {
  const bundle = await build({
    entryPoints: ['src/article.ts'],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'reader',
  })
  extractor = bundle.outputFiles[0].text
})

async function read(page: Page, html: string, selection?: string) {
  await page.setContent('<html lang="en"><body>' + html + '</body></html>')
  await page.addScriptTag({ content: extractor })
  const result = await page.evaluate(selector => {
    const range = selector ? document.createRange() : undefined
    if (range && selector) range.selectNodeContents(document.querySelector(selector)!)
    const { reader } = window as typeof window & { reader: { extractArticle: typeof extractArticle } }
    const article = reader.extractArticle(range)
    const mismatches = article.words.filter(
      (word, i) => article.range(i)?.toString() !== article.text.slice(word.start, word.end)
    )
    return { text: article.text, mismatches }
  }, selection)
  expect(result.mismatches).toEqual([])
  return result.text
}

const intro = 'The library opened its new reading room after almost two years of renovation.'
const ending = 'The last reader closed the door just before midnight.'

test('BBC topic and promotion blocks include dates outside the story', async ({ page }) => {
  const html = `<article>
    <h1>The reading room</h1><p>${intro}</p>
    <div data-block="subheadline"><h2>Listening to readers</h2></div>
    <div data-block="text"><p>${ending}</p></div>
    <p>Sign up for our weekly newsletter.</p>
    <div data-block="topicList"><div data-testid="topic-list">
      <h2>Related topics</h2><ul><li><a>Libraries</a></li></ul>
    </div></div>
    <div data-block="promoList"><h2>More on this story</h2>
      <ul><li><div data-testid="promo"><a><p>Something else</p></a>
        <ul><li><span aria-hidden="true">Published</span>6 days ago</li></ul>
      </div></li><li>18 May 2025</li></ul>
    </div>
  </article>`
  expect(await read(page, html)).toBe(
    ['The reading room', intro, 'Listening to readers', ending].join('\n\n')
  )
  expect(await read(page, html, '[data-block=promoList]')).toContain('18 May 2025')
})

test('BBC links, events and contact forms are separate from dates in the reporting', async ({ page }) => {
  const html = `<article>
    <div data-block="headline"><h1>The reopening</h1></div>
    <p><time>11 December</time></p>
    <p>${intro} On <time>24 March</time> the new manager arrived.</p>
    <div data-block="links"><ul><li><a>More about this</a>6 days ago</li></ul></div>
    <div data-block="eventPromo"><p>Podcast</p><p>15 September</p></div>
    <p>${ending}</p>
    <div data-block="uploaderEmbed"><h2>Get in touch</h2><p>Your Voice</p></div>
  </article>`
  expect(await read(page, html)).toBe(
    `The reopening\n\n${intro} On 24 March the new manager arrived.\n\n${ending}`
  )
})

test('widget labels midway through a story do not end narration', async ({ page }) => {
  const html = `<article><p>${intro} ${intro}</p>
    <h2>Keep reading</h2><div data-testid="related-stories"><p>Try another story</p></div>
    <h3>More on this story</h3><ul><li><a>Another article</a></li></ul>
    <h2>How the most popular books are chosen</h2>
    <p>${ending}</p><p>Related topics include history and geography.</p></article>`
  expect(await read(page, html)).toBe(
    [
      `${intro} ${intro}`,
      'How the most popular books are chosen',
      ending,
      'Related topics include history and geography.',
    ].join('\n\n')
  )
})

test('the requested story wins over a longer article appended to the page', async ({ page }) => {
  const html = `<main>
    <article><h1>The reading room</h1><p>${intro}</p><p>${ending}</p></article>
    <article><h2>An unrelated story</h2><p>${'Different story. '.repeat(60)}</p></article>
  </main>`
  expect(await read(page, html)).toBe(['The reading room', intro, ending].join('\n\n'))
})

const essay = [intro, intro, intro, ending]
for (const [name, wrapper, body] of [
  ['Substack', 'typography newsletter-post post', 'class="body markup"'],
  ['Ghost', 'gh-article post tag-social-media', 'class="gh-content"'],
  ['WordPress', 'category-breadcrumbs', 'class="entry-content"'],
  ['The Hill', 'article__content', 'class="article__text body-copy"'],
  ['Indian Express', 'post', 'id="pcl-full-content"'],
]) {
  test(`${name} keeps the primary prose and skips neighboring cards`, async ({ page }) => {
    const html = `<article class="${wrapper}">
      <h1>Opening day</h1><div ${body}>
        ${essay.map(t => `<p>${t}</p>`).join('')}
        <div class="newsletter-signup"><p>Never miss a post</p></div>
      </div>
      <div><p>Discover what else is happening today</p></div>
      <p class="article-copyright">All rights reserved</p>
    </article>`
    expect(await read(page, html)).toBe(['Opening day', ...essay].join('\n\n'))
  })
}

test('TIME and Axios utility classes mentioning widgets do not hide the story', async ({ page }) => {
  const html = `<main><h1>The reading room</h1>
    <div class="container group/header-newsletter">
      <div data-cy="story-body"><div class="grid [&_.axios-visual-newsletter-fallback-image]:hidden">
        ${essay.map(t => `<p>${t}</p>`).join('')}
      </div></div>
    </div>
    <div class="article-newsletter"><p>Enter your email</p></div>
  </main>`
  expect(await read(page, html)).toBe(['The reading room', ...essay].join('\n\n'))
})

test('Blogger posts using only divs and line breaks keep their linked title and inline spans', async ({
  page,
}) => {
  const html = `<h2 class="title" itemprop="name"><a href="/">Opening day</a></h2>
    <div class="post-body"><div>${intro}</div><div>${intro}<br>${intro}</div>
    <div>The last <span>rea</span>der closed the door just before midnight.</div></div>
    <div><p>Posted by the editor</p></div>`
  expect(await read(page, html)).toBe(['Opening day', intro, intro + '\n' + intro, ending].join('\n\n'))
})

test('a challenge page is silent while explicit selections remain available', async ({ page }) => {
  const html = `<title>Client Challenge</title><main><p>Enter the characters seen in the image below.</p></main>`
  expect(await read(page, html)).toBe('')
  expect(await read(page, html, 'p')).toBe('Enter the characters seen in the image below.')
})

test('a paid block in the middle of a newsletter leaves the following prose intact', async ({ page }) => {
  const discussion = 'No one subscribes to a newsletter for perfect grammar. Subscribers come for the ideas.'
  const html = `<article class="newsletter-post"><div class="dream-post-content-doc">
    <div><p>${intro}</p></div>
    <div><div><p>The following is a paid ad.</p></div><p>A promotional message.</p></div>
    <div><p>${discussion}</p></div>
    <div><p>${ending}</p></div>
    <div class="dream-post-content-paywallBreak"><p>Become a paying subscriber.</p></div>
  </div></article>`
  expect(await read(page, html)).toBe([intro, discussion, ending].join('\n\n'))
})

test('a press release ends before the contacts but keeps the entire announcement', async ({ page }) => {
  const html = `<article><p>${intro}</p><p>${intro}</p><p>${ending}</p>
    <p>To learn more about the library, visit:</p>
    <p><a href="/">Our website</a></p><p>-end-</p><p>Press contacts</p></article>`
  expect(await read(page, html)).toBe([intro, intro, ending].join('\n\n'))
})

test('the main body can follow a separate headline and summary', async ({ page }) => {
  const html = `<main><article><h1>The reading room</h1><p>${intro}</p></article>
    <article><div class="js-listicle-body"><div class="body-description">
    ${essay.map(t => `<p>${t}</p>`).join('')}</div></div></article></main>`
  expect(await read(page, html)).toBe(['The reading room', ...essay].join('\n\n'))
})

test('a visible continuation follows the introduction, while hidden sections stay out', async ({ page }) => {
  const html = `<main><h1>The reading room</h1>
    <div class="public-article-content">
      <p data-testid="article-date">Tuesday afternoon</p>
      ${essay.map(t => `<p>${t}</p>`).join('')}
    </div>
    <div class="private-article-content"><p>One final note.</p></div>
    <div class="private-article-content" style="display:none"><p>Hidden text</p></div>
    <div class="private-article-content" aria-hidden="true"><p>Hidden text</p></div>
  </main>`
  expect(await read(page, html)).toBe(['The reading room', ...essay, 'One final note.'].join('\n\n'))
})

test('embedded story feeds, advertising and reaction widgets leave no fragments', async ({ page }) => {
  const html = `<article><p>${intro}</p>
    <section class="baconPackage"><h3>For subscribers</h3><p>A different story</p></section>
    <div class="styles_subscriberRecirc__example"><h3>For subscribers</h3><p>More headlines</p></div>
    <section class="more-on"><h2>Recommended stories</h2><p>Other topics</p></section>
    <section class="mrf-irc"><p>Recommended Stories</p></section>
    <div class="o-em-consent"><p>Please change your video settings</p></div>
    <p>Advertisement</p><p>${ending}</p>
    <div class="popular-box"><ol><li>1</li></ol></div>
    <div class="kwizly-reactions"><p>Share your thoughts</p></div></article>`
  expect(await read(page, html)).toBe([intro, ending].join('\n\n'))
})

test('a separate headline wins over trending navigation and the site masthead', async ({ page }) => {
  const html = `<header><h1><a href="/">The Daily Record</a></h1></header>
    <main><div id="trending-top-bar"><h1>Trending now</h1><h1>1</h1></div>
    <h1>The reading room</h1>
    <article class="article-content">${essay.map(t => `<p>${t}</p>`).join('')}</article>
    </main>`
  expect(await read(page, html)).toBe(['The reading room', ...essay].join('\n\n'))
})

test('a hidden mobile copy cannot win over a visible desktop story', async ({ page }) => {
  const html = `<main><div style="display:none">
    <article><h1>Opening day</h1><p>${intro.repeat(10)}</p></article></div>
    <article><div style="display:none"><h1>Opening day</h1></div>
    <div><h1>Opening day</h1></div><div class="entry-content">
    ${essay.map(t => `<p>${t}</p>`).join('')}</div></article></main>`
  expect(await read(page, html)).toBe(['Opening day', ...essay].join('\n\n'))
})

test('a headline in a lead figure survives without the image caption', async ({ page }) => {
  const html = `<article><figure><h1 itemprop="headline">Opening day</h1>
    <figcaption>Photo by the editor</figcaption></figure>
    <p>${intro}</p><figure><p>A chart label</p></figure><p>${ending}</p></article>`
  expect(await read(page, html)).toBe(['Opening day', intro, ending].join('\n\n'))
})
