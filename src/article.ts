import { Readability } from '@mozilla/readability'
import { segmentWords, type Word } from './timing'

const ui = [
  'script,style,noscript,template,svg,iframe,canvas,video,audio,dialog,form,button,select,textarea,input,label',
  '[hidden],[inert],[aria-hidden=true],[contenteditable]:not([contenteditable=false])',
  '[role=button],[role=menu],[role=dialog],[role=toolbar],[role=navigation],[role=banner],[role=complementary]',
  'nav,aside,footer,address,figure,figcaption,summary,details:not([open])'
].join(',')
const extras = [
  'time,[rel=author],[role=doc-noteref],[role=doc-endnotes],sup:has(a[href^="#"])',
  '[data-testid=promo-box],[data-testid=SignOff],[data-testid=companies-tab]',
  '[data-testid=ContextWidget],[class*="read-next" i],[data-testid^="follow-topics"]',
  '.anti-fraud-message,.author-box,.affiliate-disclaimer-text,.author-list,.post-email,.citations',
  '.app-access-wall,.duet--layout--page-header:not(:has(h1)),[class*="subscription-prompt" i]',
  '.instagram-media,.twitter-tweet,.connatix_wrap,.dfp_ad--in-body,.c-list-group,[class*="email-subscribe"]',
  '[class*="author-profile" i],[class*="author-card" i],[class*="recirculation" i]',
  '[class*="footnotes" i],[class*="byline" i],[class*="author-bio" i],[class*="trust-badge"]',
  '[class*="newsletter" i],[class*="related-" i],[class*="recommended" i],[class*="social-" i]',
  '[class*="share-" i],[class*="follow-topics" i],[class*="advert" i],[class*="ad-slot" i]',
  '[class*="comments" i],[class*="cookie-" i],[class*="breadcrumb" i],[class*="sr-only" i]',
  '[id=comments],[role=contentinfo],[role=tablist],[role=tab],.toc,.sidebar,.caption,.ad,.promo'
].join(',')
const prose = 'p,li,blockquote,dd,dt,[data-testid^="paragraph-"],[data-testid="article-dek"]'
const block = 'h1,h2,h3,h4,h5,h6,' + prose
const storyContainers = [
  '#storytext','.article-body-commercial-selector','.duet--layout--entry-body',
  '.entry-content','.articleWrap','.c-article-body','.article-content','.article__body',
  '.post-body','[itemprop=articleBody]', '.ArticleBody-articleBody'
].join(',')

function isBoilerplate(section: Element) {
  const text = section.textContent?.trim() ?? ''
  if (text.length > 420) return false
  return /^(?:\d+ min read|most (?:viewed|popular|read)|read next|related (?:tags|terms|articles)|share|keep reading|# of hits|follow on social media|view this post on Instagram|author|_+|[-–]end[-–])$/i.test(text) ||
    /^(?:subscribe to|sign up (?:for|to)|view this post on|featured videos from|enjoying our latest|log in or create an account|when you purchase through links)/i.test(text) ||
    /(?:newsletter.{0,150}(?:sign up|subscribe)|contributed reporting\.?$|verify (?:any )?outreach from)/i.test(text)
}

export type Article = {
  text: string
  words: Word[]
  range: (index: number) => Range | undefined
  wordAt: (x: number, y: number) => number
  language: string
}
// A selection from a frame or text field may have no range in the main document.
// In that case use only what Chrome sent with the explicit menu command.
export function selectionText(text: string): Article {
  const language = document.documentElement.lang || navigator.language
  return { text, language, words: segmentWords(text, language), range: () => undefined, wordAt: () => -1 }
}
type Span = { start: number, node: Text, offset: number, length: number }

function visible(el: Element) {
  const style = getComputedStyle(el)
  return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0' &&
    !(style.position === 'absolute' && (style.clip !== 'auto' || style.clipPath === 'inset(50%)'))
}

// Prefer semantic articles. For unmarked sites let Readability score an inert copy,
// using temporary IDs on the copy to recover the corresponding live DOM elements.
function findBody(): { root: Element, selected?: Set<Element>, blocks: string } {
  const candidates = Array.from(document.querySelectorAll('article,[role=article],[itemprop=articleBody]'))
  let best: Element | undefined
  let score = 0
  for (const root of candidates) {
    if (root.closest(ui) || !visible(root)) continue
    let size = 0
    for (const p of root.querySelectorAll(prose)) {
      if (!p.closest(ui + ',' + extras)) size += p.textContent?.trim().length ?? 0
    }
    if (size > score) { score = size; best = root }
  }
  const scope = best && score >= 60 ? best : document.body
  const story = Array.from(scope.querySelectorAll(storyContainers))
    .filter(e => visible(e) && !e.closest(ui + ',' + extras))
    .sort((a,b) => b.textContent!.length - a.textContent!.length)[0]
  if (story && story.textContent!.length > Math.max(220, score * .5)) {
    const selected = new Set(story.querySelectorAll(block))
    const headline = scope.querySelector('h1') ?? document.querySelector('main h1')
    if (headline) selected.add(headline)
    if (story.querySelector(prose)) return { root: document.body, selected, blocks: block }
  }
  if (best && score >= 60) return { root: best, blocks: block }

  // Some older essays are a single cell of text separated only by line breaks.
  const legacy = Array.from(document.querySelectorAll('td'))
    .find(el => !el.querySelector('td') && el.querySelectorAll('br').length >= 5 &&
      el.textContent!.length > 500 && visible(el))
  if (legacy) return { root: legacy, blocks: block + ',td' }

  const blocks = block + ',div,section,main,article,td'
  const original = Array.from(document.querySelectorAll(blocks))
  try {
    const clone = document.cloneNode(true) as Document
    clone.querySelectorAll(blocks).forEach((el, i) => el.setAttribute('data-lamplight-block', String(i)))
    clone.querySelectorAll(ui + ',' + extras).forEach(el => el.remove())
    const parsed = new Readability<Element>(clone, {
      charThreshold: 80, disableJSONLD: true,
      serializer: node => node as Element
    }).parse()?.content
    if (parsed) {
      const selected = new Set<Element>()
      parsed.querySelectorAll('[data-lamplight-block]').forEach(copy => {
        const node = original[Number(copy.getAttribute('data-lamplight-block'))]
        if (node) selected.add(node)
      })
      if (selected.size) {
        const title = document.querySelector('main h1,article h1') ?? document.querySelector('h1')
        if (title) selected.add(title)
        return { root: document.body, selected, blocks }
      }
    }
  } catch { /* A site may use custom markup Readability cannot parse. */ }
  return { root: best ?? document.querySelector('main,[role=main]') ?? document.body, blocks: block }
}

export function extractArticle(selection?: Range, sample?: HTMLElement): Article {
  const manual = Boolean(selection || sample)
  const { root, selected, blocks } = manual
    ? { root: sample ?? document.body, selected: undefined, blocks: block + ',div,section,main,article' }
    : findBody()
  const skip = manual ? 'script,style,noscript,template,svg,[hidden],input,textarea' : ui + ',' + extras
  const ignored = new WeakMap<Element, boolean>()
  function skipElement(el: Element): boolean {
    if (ignored.has(el)) return ignored.get(el)!
    const hide = el.matches(skip) || !visible(el) || Boolean(el.parentElement && skipElement(el.parentElement))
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
        if (node.tagName === 'BR') separator = '\n'
        return NodeFilter.FILTER_SKIP
      }
      return NodeFilter.FILTER_ACCEPT
    }
  })
  let current: Node | null
  while ((current = walker.nextNode())) {
    const node = current as Text
    const parent = node.parentElement!
    const section = parent.closest(blocks) ?? (manual ? root : null)
    if (!section || (selected && !selected.has(section)) || skipElement(parent)) continue
    if (!manual) {
      if (bodySize > 120 && section !== last && section.matches('h2,h3,h4,p') &&
          /^(?:last updated on|related tags|keep reading|featured videos from .+|[-–]end[-–]|most popular)$/i.test(section.textContent?.trim() ?? '')) break
      if (!checked.has(section)) checked.set(section, isBoilerplate(section))
      if (checked.get(section)) continue
      if (parent.closest('header') && !section.matches('h1,[data-testid=article-dek]')) continue
      const link = parent.closest('a')
      if (link && (link.textContent?.trim() === section.textContent?.trim() || link.closest('li') &&
          link.textContent!.length > section.textContent!.length * 0.8)) continue
      if (section.matches('li') && section.closest('[role=menu],nav,ul[class*="menu" i]')) continue
    }
    const start = node === selection?.startContainer ? selection.startOffset : 0
    const end = node === selection?.endContainer ? selection.endOffset : node.length
    const value = node.data.slice(start, end)
    // Keep mappings in UTF-16 offsets, even for an individual word split by inline tags.
    for (const m of value.matchAll(/\s+|[^\s]+/gu)) {
      if (/^\s/u.test(m[0])) { separator ||= ' '; continue }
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
    let lo = 0, hi = spans.length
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
    const a = spanAt(word.start), b = spanAt(word.end - 1)
    if (!a.node.isConnected || !b.node.isConnected || b.offset + b.length > b.node.length) return
    const r = document.createRange()
    r.setStart(a.node, a.offset + word.start - a.start)
    r.setEnd(b.node, b.offset + word.end - b.start)
    return r
  }
  function wordAt(x: number, y: number) {
    const caret = document.caretRangeFromPoint(x, y)
    if (!caret || !(caret.startContainer instanceof Text)) return -1
    // A caret can land on either edge of a glyph, including in an inline tag.
    // Check the actual client rect too, so blank margins never trigger a seek.
    let low = 0, high = words.length
    while (low < high) {
      const mid = (low + high) >> 1
      const r = range(mid)
      if (!r) return -1
      if (r.comparePoint(caret.startContainer, caret.startOffset) > 0) low = mid + 1
      else high = mid
    }
    for (const candidate of [low, low + 1]) {
      const r = range(candidate)
      if (r && Array.from(r.getClientRects()).some(b => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom)) {
        return candidate
      }
    }
    return -1
  }
  return { text, words, language, range, wordAt }
}
