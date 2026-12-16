// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Signal } from 'signal-polyfill'
import { createApp } from './app.js'
import { createElement, Fragment } from '../element/index.js'
import { inject, onMounted, provide } from '../render/basic/hooks/hooks.js'
import {
  clearSSRSignals,
  getRegisteredSignals,
  registerSSRSignal,
} from '../render/ssr/index.js'

declare global {
  // eslint-disable-next-line no-var
  var Signal: typeof import('signal-polyfill').Signal
}

describe('createApp in a real Node environment', () => {
  beforeAll(() => {
    globalThis.Signal = Signal
  })

  beforeEach(() => {
    clearSSRSignals()
  })

  it('renders through renderToHTML without any DOM globals', async () => {
    expect(typeof globalThis.document).toBe('undefined')
    expect(typeof globalThis.window).toBe('undefined')

    const app = createApp(
      createElement('main', { class: 'article', title: 'A "quoted" & <safe> value' }, 'Hello <world> & friends')
    )

    const html = await app.renderToHTML()

    expect(html).toBe(
      '<main title="A &quot;quoted&quot; &amp; &lt;safe&gt; value" class="article">'
      + 'Hello &lt;world&gt; &amp; friends</main>'
    )
  })

  it('does not run mount lifecycle callbacks while rendering HTML', async () => {
    let mounted = false

    function Page() {
      onMounted(() => {
        mounted = true
      })

      return () => createElement('article', {}, 'Static content')
    }

    const html = await createApp(Page).renderToHTML()

    expect(html).toBe('<article>Static content</article>')
    expect(mounted).toBe(false)
  })

  it('serializes void elements, boolean attributes and raw HTML correctly', async () => {
    const html = await createApp(
      createElement('section', { class: 'content' },
        createElement('img', { src: '/cover.png', alt: 'Cover' }),
        createElement('br', {}),
        createElement('input', { disabled: true, hidden: false }),
        createElement('div', { innerHTML: '<strong>Bold</strong>' })
      )
    ).renderToHTML()

    expect(html).toBe(
      '<section class="content">'
      + '<img src="/cover.png" alt="Cover"><br><input disabled>'
      + '<div><strong>Bold</strong></div>'
      + '</section>'
    )
  })

  it('keeps falsy placeholders as comments and supports string styles', async () => {
    const html = await createApp(
      createElement('div', { style: 'color:red;font-size:16px' },
        false,
        '',
        'Visible text'
      )
    ).renderToHTML()

    expect(html).toBe(
      '<div style="color:red;font-size:16px"><!--false--><!--empty-string-->Visible text</div>'
    )
  })

  it('keeps component context available for provide and inject during SSR', async () => {
    function Consumer() {
      const theme = inject<string>('theme')
      return () => createElement('span', {}, theme ?? 'missing')
    }

    function Provider() {
      provide('theme', 'dark')
      return () => createElement('section', {}, createElement(Consumer, {}))
    }

    await expect(createApp(Provider).renderToHTML()).resolves.toBe(
      '<section><span>dark</span></section>'
    )
  })

  it('renders fragments and sibling text nodes without a wrapper', async () => {
    function Page() {
      return () => createElement(
        Fragment,
        {},
        createElement('h1', {}, 'Title'),
        ' and ',
        createElement('p', {}, 'Body')
      )
    }

    await expect(createApp(Page).renderToHTML()).resolves.toBe(
      '<h1>Title</h1> and <p>Body</p>'
    )
  })

  it('clears SSR signal state when rendering fails', async () => {
    registerSSRSignal('unsupported', { get: () => 1n })

    await expect(createApp(createElement('div', {}, 'Content')).renderToHTML()).rejects.toThrow()
    expect(getRegisteredSignals()).toEqual({})
  })
})
