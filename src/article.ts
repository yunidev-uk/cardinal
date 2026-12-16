import { Readability } from '@mozilla/readability'
import { segmentWords, type Word } from './timing'

const ui = [
  'script,style,noscript,template,svg,iframe,canvas,video,audio,dialog,form,button,select,textarea,input,label',
  '[hidden],[inert],[aria-hidden=true],[contenteditable]:not([contenteditable=false])',
  '[role=button],[role=menu],[role=dialog],[role=toolbar],[role=navigation],[role=banner],[role=complementary]',
  'nav,aside,footer,address,figure:not(:has(h1[itemprop=headline])),figcaption,summary,details:not([open])',
].join(',')
const extras = [
  'time:not(p time),[rel=author],[role=doc-noteref],[role=doc-endnotes],sup:has(a[href^="#"])',
  // The BBC keeps topic links, recommended headlines and dates inside article.
  '[data-block=topicList],[data-block=promoList],[data-block=uploaderEmbed],[data-block=eventPromo]',
  'article:has([data-block=headline]) [data-block=links],.popular-box,.person__bio,.kwizly-reactions',
  '.disclaimer-affiliate,.next-post,.articleAuthorBioFooter,.c-ccb,.about-box,.journey-unit__container',
  '.dream-post-content-paywallBreak,.gh-content #those-good-posts,.gh-content #those-good-posts ~ *',
  '.baconPackage,[class*="subscriberRecirc"],section.more-on,section.mrf-irc,.a-read-more,.o-em-consent,.edTag,.text-meta:has(time)',
  '.reporter-contact,.show-comments,#trending-top-bar,.c-article-you-might-also-like,[data-testid=article-date]',
  '.entryFooter,.post-content h2[id$="-holiday-deals"],.post-content h2[id$="-holiday-deals"] + ul',
  '.hawk-deal-widget-text-body-description,.wp-block-ziff-davis-exco-video',
  '[class*="GenericCalloutWrapper"],[class*="columnSignup__"],[class^="whybox_wrapper-"]:has(a)',
  '[class^="article_date_and_read_time-"],[class^="article_authors-"]',
  '.c-news-detail__restricted,.ctn_freemium_article,.c-paywall,[class*="subscriptionPleaContainer"]',
  '[class*="ArticleFooter_authorFooter"],[class*="stayConnected__wrapper"],[class*="deepDive__wrapper"]',
  '[data-testid=topic-list],[data-testid=promo]',
  '[data-testid=promo-box],[data-testid=SignOff],[data-testid=companies-tab]',
  '[data-testid=ContextWidget],[class*="read-next" i],[data-testid^="follow-topics"]',
  '[data-testid=related-content],[data-testid=related-stories],[data-component=relatedContent]',
  '.article-copyright,.content__tags,.post-tags,.post-navigation,.post-footer,.entry-footer,.gh-post-upgrade-cta',
  '.anti-fraud-message,.author-box,.affiliate-disclaimer-text,.author-list,.post-email,.citations',
  '.app-access-wall,.duet--layout--page-header:not(:has(h1)),[class*="subscription-prompt" i]',
  '.instagram-media,.twitter-tweet,.connatix_wrap,.dfp_ad--in-body,.c-list-group,[class*="email-subscribe"]',
  '[class*="author-profile" i],[class*="author-card" i],[class*="recirculation" i]',
  '[class*="footnotes" i],[class*="byline" i],[class*="author-bio" i],[class*="trust-badge"]',
  // Match widget class names, not utility tokens like group/header-newsletter
  // or [&_.newsletter-image]:hidden on an ancestor of the prose.
  '[class^="newsletter" i],[class*=" newsletter" i],[class*="-newsletter" i]:not([class*="/"],[class*="["])',
  '[class*="related-" i],[class*="recommended" i],[class*="social-" i]',
  '[class*="share-" i],[class*="follow-topics" i],[class*="advert" i],[class*="ad-slot" i]',
  '[class*="comments" i],[class*="cookie-" i],[class*="breadcrumb" i],[class*="sr-only" i]',
  '[id=comments],[role=contentinfo],[role=tablist],[role=tab],.toc,.sidebar,.caption,.ad,.promo',
].join(',')
const prose = 'p,li,blockquote,dd,dt,[data-testid^="paragraph-"],[data-testid="article-dek"]'
const block = 'h1,h2,h3,h4,h5,h6,.entryPage .beat-row1,' + prose
const storyContainers = [
  '#storytext',
  '.article-body-commercial-selector',
  '.duet--layout--entry-body',
  '.entry-content',
  '.articleWrap',
  '.c-article-body',
  '.article-content',
  '.article__body',
  '.post-body',
  '[itemprop=articleBody]',
  '.ArticleBody-articleBody',
  '.body.markup',
  '.gh-content',
  '[data-cy=story-body]',
  '.article__text.body-copy',
  '.public-article-content',
  '#pcl-full-content',
  '#article-body',
  '[class*="gutenbergContent__content"]',
  '.RichTextStoryBody',
  '.entry.entryPage',
  '.js-listicle-body .body-description',
].join(',')
// WordPress puts category slugs on the article, Ghost adds tag-social-media,
// and Substack labels the article itself newsletter-post. Widget hints should
// never veto a whole document or its primary story container.
const skipped =
  ui + ',:is(' + extras + '):not(html,body,main,article,[role=main],[role=article],' + storyContainers + ')'

function isBoilerplate(section: Element) {
  const raw = section.textContent ?? ''
  if (raw.length > 420) return false
  const text = raw.trim().replace(/\s+/g, ' ')
  if (
    section.matches('h2,h3,h4,h5,h6') &&
    /^(?:related topics|more on this story|more from (?:forbes|zdnet)|next article|archivado en|about the authors?|what readers are saying|in this article)$/i.test(
      text
    )
  )
    return true
  if (section.querySelector('time')?.textContent?.trim() === text) return true
  return (
    /^(?:\d+ min read|most (?:viewed|popular|read)|read (?:next|more)|related (?:tags|terms|articles)|share|keep reading|# of hits|follow on social media|view this post on Instagram|author|comments\s*\(\d+\)|_+|[-–]end[-–])[:.]?$/i.test(
      text
    ) ||
    /^(?:advertisement|suscríbete para seguir leyendo|what readers are saying|updated: \d+:\d\d [ap]\.m\. ET)$/i.test(
      text
    ) ||
    (section.matches('p.text-meta') && /^\w+ \d{1,2}, \d{4}$/.test(text)) ||
    /^(?:this is a breaking news story\. check back for updates|follow \w+: threads, |.{0,165}\? let us know (?:down )?in the comments\.|you can learn more here:$)/i.test(
      text
    ) ||
    (/^read more:\s/i.test(text) && section.querySelector('a') !== null) ||
    /^(?:let us know what you think about this article\. submit a letter|.{0,180}contact us below\.|send us tips, comments, questions, and )/i.test(
      text
    ) ||
    /^(?:additional reporting by |follow .{0,70}news on (?:bbc sounds|facebook|instagram)|posted by .{1,60} on behalf of )/i.test(
      text
    ) ||
    /^(?:.{0,180} )?contributed (?:reporting )?to this (?:story|report|article)\.?$/i.test(text) ||
    /^for (?:more information on|more details about) .+[, ] visit:$/i.test(text) ||
    /^to learn more about .+, visit:$/i.test(text) ||
    /^(?:subscribe to|sign up (?:for|to)|view this post on|featured videos from|enjoying our latest|log in or create an account|when you purchase through links)/i.test(
      text
    ) ||
    /(?:newsletter.{0,150}(?:sign up|subscribe)\b|contributed reporting\.?$|verify (?:any )?outreach from|is a reader-supported publication\. To receive new posts|sign up to get stories like this one)/i.test(
      text
    )
  )
}

// Only stop on explicit end markers. A generic "Keep reading" heading can
// introduce a mid-story widget, with more reporting immediately below it.
function endsArticle(section: Element) {
  if (section.matches('.entry-content h1:has(a[href$="#upcoming"])')) {
    return /^upcoming appearances\b/i.test(section.textContent?.trim() ?? '')
  }
  return (
    section.matches('h2,h3,h4,p') &&
    /^(?:last updated on|[-–]end[-–]|register for free to continue reading)$/i.test(
      section.textContent?.trim() ?? ''
    )
  )
}

export type Article = {
  text: string
  words: Word[]
  range: (index: number) => Range | undefined
  wordAt: (x: number, y: number) => number
  language: string
}
// A selection from a frame or text field may have no range in the main document.
// In that case use only what the browser sent with the explicit menu command.
export function selectionText(text: string): Article {
  const language = document.documentElement.lang || navigator.language
  return { text, language, words: segmentWords(text, language), range: () => undefined, wordAt: () => -1 }
}
type Span = { start: number; node: Text; offset: number; length: number }

function visible(el: Element) {
  const style = getComputedStyle(el)
  return (
    style.display !== 'none' &&
    style.visibility !== 'hidden' &&
    style.opacity !== '0' &&
    !(style.position === 'absolute' && (style.clip !== 'auto' || style.clipPath === 'inset(50%)'))
  )
}

// Desktop and mobile copies often have identical headings and different
// hidden parents. Score the same visible branch we can actually narrate.
function available(el: Element) {
  if (el.closest(skipped)) return false
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (!visible(node)) return false
  }
  return true
}

// A masthead is often the first h1. Prefer a heading matching the page title,
// including when the publisher placed it just above the article.
function findHeadline() {
  const title = document.title.toLowerCase()
  const headings = Array.from(document.querySelectorAll('h1,h2.title[itemprop=name],.entryPage h2')).filter(
    available
  )
  return (
    headings.find(el => {
      const text = el.textContent?.trim().toLowerCase()
      return text && text.length > 6 && title.includes(text)
    }) ??
    headings.find(el =>
      el.matches(
        'article h1,main h1,h1[itemprop=headline],h2.title[itemprop=name],h1.Page-headline,h1.headline__text'
      )
    )
  )
}

// Prefer semantic articles. For unmarked sites let Readability score an inert copy,
// using temporary IDs on the copy to recover the corresponding live DOM elements.
function findBody(): { root: Element; selected?: Set<Element>; blocks: string } {
  // An access challenge can have enough prose to score as a story.
  if (
    /^(?:Client Challenge|Subscribe to read|Bloomberg - Are you a robot\?|Just a moment\.\.\.|Taking a Nap — Write\.as)$/i.test(
      document.title.trim()
    )
  ) {
    return { root: document.body, selected: new Set(), blocks: block }
  }
  const candidates = Array.from(document.querySelectorAll('article,[role=article],[itemprop=articleBody]'))
  const primaryTitle = findHeadline()
  let best: Element | undefined
  let score = 0
  for (const root of candidates) {
    if (!available(root)) continue
    let size = 0
    for (const p of root.querySelectorAll(prose)) {
      if (!p.closest(skipped)) size += p.textContent?.trim().length ?? 0
    }
    // A news feed may append a much longer article after the requested one.
    if (
      size >= 60 &&
      primaryTitle &&
      root.contains(primaryTitle) &&
      (size >= 300 || root.querySelectorAll('p').length >= 2)
    ) {
      best = root
      score = size
      break
    }
    if (size > score) {
      score = size
      best = root
    }
  }
  const scope = best && score >= 60 ? best : document.body
  const story = (
    scope.matches(storyContainers) ? [scope] : Array.from(scope.querySelectorAll(storyContainers))
  )
    .filter(available)
    .sort((a, b) => b.textContent!.length - a.textContent!.length)[0]
  if (story && story.textContent!.length > Math.max(220, score * 0.5)) {
    // Some Blogger templates only use divs, spans and line breaks for prose.
    const blocks = story.querySelector(prose) ? block : block + ',div,section'
    const selected = new Set([story, ...story.querySelectorAll(blocks)])
    // POLITICO can render the remainder as a visible sibling after the lead.
    // The ordinary visibility and exclusion checks apply to both sections.
    if (story.matches('.public-article-content')) {
      for (const part of story.parentElement!.querySelectorAll(':scope > .private-article-content')) {
        part.querySelectorAll(blocks).forEach(el => selected.add(el))
      }
    }
    const headline = primaryTitle ?? story.querySelector('h1')
    const context = story.previousElementSibling
    if (context?.matches('.crayons-article__context-note'))
      context.querySelectorAll(blocks).forEach(el => selected.add(el))
    if (headline) selected.add(headline)
    return { root: document.body, selected, blocks }
  }
  if (best && score >= 60) {
    if (primaryTitle && !best.contains(primaryTitle) && !best.querySelector('h1')) {
      return {
        root: document.body,
        selected: new Set([primaryTitle, ...best.querySelectorAll(block)]),
        blocks: block,
      }
    }
    return { root: best, blocks: block }
  }

  // Some older essays are a single cell of text separated only by line breaks.
  const legacy = Array.from(document.querySelectorAll('td')).find(
    el =>
      !el.querySelector('td') &&
      el.querySelectorAll('br').length >= 5 &&
      el.textContent!.length > 500 &&
      visible(el)
  )
  if (legacy) return { root: legacy, blocks: block + ',td' }

  const blocks = block + ',div,section,main,article,td'
  const original = Array.from(document.querySelectorAll(blocks))
  try {
    const clone = document.cloneNode(true) as Document
    clone.querySelectorAll(blocks).forEach((el, i) => el.setAttribute('data-cardinal-block', String(i)))
    clone.querySelectorAll(skipped).forEach(el => el.remove())
    const parsed = new Readability<Element>(clone, {
      charThreshold: 80,
      disableJSONLD: true,
      serializer: node => node as Element,
    }).parse()?.content
    if (parsed) {
      const selected = new Set<Element>()
      parsed.querySelectorAll('[data-cardinal-block]').forEach(copy => {
        const node = original[Number(copy.getAttribute('data-cardinal-block'))]
        if (node) selected.add(node)
      })
      if (selected.size) {
        const title = primaryTitle ?? document.querySelector('h1:not(:has(a))')
        if (title) selected.add(title)
        return { root: document.body, selected, blocks }
      }
    }
  } catch {
    /* A site may use custom markup Readability cannot parse. */
  }
  return { root: best ?? document.querySelector('main,[role=main]') ?? document.body, blocks: block }
}

export function extractArticle(selection?: Range, sample?: HTMLElement): Article {
  const manual = Boolean(selection || sample)
  const { root, selected, blocks } = manual
    ? { root: sample ?? document.body, selected: undefined, blocks: block + ',div,section,main,article' }
    : findBody()
  const skip = manual ? 'script,style,noscript,template,svg,[hidden],input,textarea' : skipped
  const ignored = new WeakMap<Element, boolean>()
  function skipElement(el: Element): boolean {
    if (ignored.has(el)) return ignored.get(el)!
    const hide =
      el.matches(skip) || !visible(el) || Boolean(el.parentElement && skipElement(el.parentElement))
    ignored.set(el, hide)
    return hide
  }

  const spans: Span[] = []
  let text = ''
  let last: Element | null = null
  let separator = ''
  let bodySize = 0
  const checked = new Map<Element, boolean>()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (selection && !selection.intersectsNode(node)) return NodeFilter.FILTER_REJECT
      if (node instanceof Element) {
        if (node.matches(skip)) return NodeFilter.FILTER_REJECT
        if (node.tagName === 'BR' || node.matches('.id-r-component.br')) separator = '\n'
        if (
          !manual &&
          node.matches('.dream-post-content-doc > div') &&
          /^(?:the following is (?:a )?paid ad\b|want more .{1,50}\? upgrade to premium|our \d+-day free trial is ending)/i.test(
            node.textContent?.trimStart() ?? ''
          )
        ) {
          return NodeFilter.FILTER_REJECT
        }
        return NodeFilter.FILTER_SKIP
      }
      return NodeFilter.FILTER_ACCEPT
    },
  })
  let current: Node | null
  while ((current = walker.nextNode())) {
    const node = current as Text
    const parent = node.parentElement!
    const section = parent.closest(blocks) ?? (manual ? root : null)
    if (!section || (selected && !selected.has(section)) || skipElement(parent)) continue
    if (!manual) {
      if (!checked.has(section)) {
        if (bodySize > 120 && endsArticle(section)) break
        checked.set(section, isBoilerplate(section))
      }
      if (checked.get(section)) continue
      if (
        parent.closest('header') &&
        !section.matches('h1,h2.title[itemprop=name],[data-testid=article-dek]')
      )
        continue
      const link = parent.closest('a')
      if (
        link &&
        !section.matches('h1,h2.title[itemprop=name],.entryPage h2:first-child') &&
        (link.textContent?.trim() === section.textContent?.trim() ||
          (link.closest('li') && link.textContent!.length > section.textContent!.length * 0.8))
      )
        continue
      if (section.matches('li') && section.closest('[role=menu],nav,ul[class*="menu" i]')) continue
    }
    const start = node === selection?.startContainer ? selection.startOffset : 0
    const end = node === selection?.endContainer ? selection.endOffset : node.length
    const value = node.data.slice(start, end)
    if (
      !manual &&
      /^What are your views on this\? Tell us in the comments section below\.$/i.test(value.trim())
    )
      continue
    // Keep mappings in UTF-16 offsets, even for an individual word split by inline tags.
    for (const m of value.matchAll(/\s+|[^\s]+/gu)) {
      if (/^\s/u.test(m[0])) {
        separator ||= ' '
        continue
      }
      if (text) text += last !== section ? '\n\n' : separator
      separator = ''
      last = section
      spans.push({ start: text.length, node, offset: start + m.index!, length: m[0].length })
      text += m[0]
      if (!section.matches('h1,h2,h3,h4,h5,h6')) bodySize += m[0].length
    }
  }

  const language = document.documentElement.lang || navigator.language
  if (!manual && bodySize < 30) text = ''
  const words = segmentWords(text, language)
  function spanAt(index: number) {
    let lo = 0,
      hi = spans.length
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1
      if (spans[mid].start <= index) lo = mid
      else hi = mid
    }
    return spans[lo]
  }
  function range(index: number) {
    const word = words[index]
    if (!word) return
    const a = spanAt(word.start),
      b = spanAt(word.end - 1)
    if (!a.node.isConnected || !b.node.isConnected || b.offset + b.length > b.node.length) return
    const r = document.createRange()
    r.setStart(a.node, a.offset + word.start - a.start)
    r.setEnd(b.node, b.offset + word.end - b.start)
    return r
  }
  function wordAt(x: number, y: number) {
    // Older Chromium builds only have the non-standard Range API.
    const caret = document.caretPositionFromPoint?.(x, y)
    const fallback = caret ? null : document.caretRangeFromPoint?.(x, y)
    const node = caret?.offsetNode ?? fallback?.startContainer
    const offset = caret?.offset ?? fallback?.startOffset
    if (!(node instanceof Text) || offset === undefined) return -1
    // A caret can land on either edge of a glyph, including in an inline tag.
    // Check the actual client rect too, so blank margins never trigger a seek.
    let low = 0,
      high = words.length
    while (low < high) {
      const mid = (low + high) >> 1
      const r = range(mid)
      if (!r) return -1
      if (r.comparePoint(node, offset) > 0) low = mid + 1
      else high = mid
    }
    for (const candidate of [low, low + 1]) {
      const r = range(candidate)
      if (
        r &&
        Array.from(r.getClientRects()).some(b => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom)
      ) {
        return candidate
      }
    }
    return -1
  }
  return { text, words, language, range, wordAt }
}
