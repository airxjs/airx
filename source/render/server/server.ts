import { CSSProperties } from '../../types/index.js'
import { AirxElement, createElement, AirxComponent } from '../../element/index.js'
import { createLogger } from '../../logger/index.js'
import {
  InnerAirxComponentContext,
  Instance,
  performUnitOfWork,
  AbstractElement,
  INTERNAL_COMMENT_NODE_TYPE,
  INTERNAL_TEXT_NODE_TYPE,
} from '../basic/common.js'
import { createCommitWalker } from '../basic/commit-walker.js'
import { removeDeletions, insertDomIntoParent, createPropClassifier } from '../basic/commit-helpers.js'
import { PluginContext } from '../basic/plugins/index.js'
import { hydrate as clientHydrate, type HydrateOptions } from '../browser/index.js'
import {
  generateStateSnapshot,
  injectStateSnapshotIntoHTML,
  clearSSRSignals,
} from '../ssr/index.js'

function camelToKebab(str: string): string {
  return str.replace(/([A-Z])/g, (match, p1, offset) => {
    if (offset === 0) {
      return p1.toLowerCase()
    } else {
      return '-' + p1.toLowerCase()
    }
  })
}

function escapeHTML(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function sanitizeComment(value: string): string {
  return value.replace(/--/g, '- -')
}

const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

class ServerElement implements AbstractElement {
  static createTextNode(content: string) {
    const dom = new ServerElement('#text')
    dom.content = content
    return dom
  }

  static createComment(content: string) {
    const dom = new ServerElement('#comment')
    dom.content = content
    return dom
  }

  static createElement(tag: string) {
    return new ServerElement(tag)
  }

  readonly nodeType: number

  constructor(public nodeName: string) {
    this.nodeType = nodeName === '#text' ? 3 : nodeName === '#comment' ? 8 : 1
    this.style = {}
    this.content = ''
    this.children = []
    this.className = ''
    this.attributes = new Map()
  }

  firstChild?: ServerElement
  nextSibling?: ServerElement
  parentNode?: ServerElement

  className: string
  style: CSSProperties | string
  private content: string
  private children: ServerElement[]
  private attributes: Map<string, string>
  private rawHTML: string | null = null

  removeChild(dom: ServerElement) {
    /* eslint-disable @typescript-eslint/ban-ts-comment */
    const index = this.children.findIndex(v => v === dom)
    if (index != -1) {
      this.children.splice(index, 1)
      if (index > 0) this.children[index - 1].nextSibling = this.children[index]
    }
    this.firstChild = this.children[0]
    dom.parentNode = undefined
    dom.nextSibling = undefined
    /* eslint-enable @typescript-eslint/ban-ts-comment */
  }

  appendChild(dom: ServerElement) {
    dom.parentNode = this

    if (this.children.length > 0) {
      this.children[this.children.length - 1].nextSibling = dom
    }

    this.firstChild = this.children[0]
    this.children.push(dom)
  }

  insertBefore(dom: ServerElement, refNode: ServerElement | null) {
    if (refNode === null) {
      return this.appendChild(dom)
    }
    const refIndex = this.children.findIndex(v => v === refNode)
    if (refIndex === -1) {
      return this.appendChild(dom)
    }
    dom.parentNode = this
    if (refIndex > 0) {
      this.children[refIndex - 1].nextSibling = dom
    } else {
      this.firstChild = dom
    }
    dom.nextSibling = refNode
    this.children.splice(refIndex, 0, dom)
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  setAttribute(name: string, value: any) {
    if (value === false || value == null) {
      this.attributes.delete(name)
      return
    }
    if (value === true) {
      this.attributes.set(name, '')
      return
    }
    if (value === '') {
      this.attributes.delete(name)
      return
    }
    if (name === 'class') return this.className = String(value)
    if (name === 'style') return this.style = value as CSSProperties | string
    this.attributes.set(name, String(value))
  }

  removeAttribute(name: string) {
    this.attributes.delete(name)
    if (name === 'class') {
      this.className = ''
    }
    if (name === 'style') {
      this.style = {}
    }
  }

  setTextContent(content: string) {
    this.content = content
  }

  setInnerHTML(content: string | null) {
    this.rawHTML = content
  }

  toChildrenString(): string {
    return this.children.map(child => child.toString()).join('')
  }

  toString(): string {
    if (this.nodeName === '#text') return escapeHTML(this.content)
    if (this.nodeName === '#comment') return `<!--${sanitizeComment(this.content)}-->`

    const styleString = typeof this.style === 'string'
      ? this.style
      : Object.entries(this.style)
        .map(([key, value]) => `${camelToKebab(key)}:${value == null ? '' : String(value)}`)
        .join(';')

    const attributes = [...this.attributes.entries()]
    if (styleString.length > 0) attributes.push(['style', styleString])
    if (this.className.length > 0) attributes.push(['class', this.className])
    const attributesString = attributes
      .map(([name, value]) => value === '' ? ` ${name}` : ` ${name}="${escapeHTML(value)}"`)
      .join('')
    const normalizedTagName = this.nodeName.toLowerCase()
    const isVoidElement = VOID_ELEMENTS.has(normalizedTagName)
    const content = this.rawHTML ?? (isVoidElement ? '' : this.toChildrenString())

    if (isVoidElement) {
      return `<${this.nodeName}${attributesString}>`
    }

    return `<${this.nodeName}${attributesString}>${content}</${this.nodeName}>`
  }
}

interface RenderContext {
  rootInstance: Instance<ServerElement>
  needCommitDom: boolean
  nextUnitOfWork: Instance<ServerElement> | null
}

type ServerCompleteHandler = (data: string) => void

export function render(pluginContext: PluginContext, element: AirxElement, onComplete: ServerCompleteHandler) {
  const rootInstance: Instance<ServerElement> = {
    domRef: ServerElement.createElement('div'),
    context: new InnerAirxComponentContext()
  }
  rootInstance.context.instance = rootInstance

  const context: RenderContext = {
    rootInstance,
    nextUnitOfWork: null,
    needCommitDom: false
  }

  const appInstance: Instance<ServerElement> = {
    element,
    parent: context.rootInstance,
    memoProps: { ...element.props },
    context: new InnerAirxComponentContext()
  }

  appInstance.context.instance = appInstance

  context.rootInstance.child = appInstance
  context.nextUnitOfWork = appInstance

  /**
   * 提交 Dom 变化
   */
  function commitDom(rootInstance: Instance<ServerElement>, rootNode?: ServerElement) {
    const logger = createLogger('commitDom')
    logger.debug('commitDom', rootInstance)

    type PropsType = Record<string, unknown>

    function updateDomProperties(dom: ServerElement, nextProps: PropsType, prevProps: PropsType = {}) {
      // https://developer.mozilla.org/zh-CN/docs/Web/API/Node
      if (dom.nodeName === '#text' || dom.nodeName === '#comment') {
        dom.setTextContent(String(nextProps.textContent ?? ''))
        return
      }

      const classifier = createPropClassifier()
      const { isProperty, isGone, isNew } = classifier

      // remove old style
      const oldStyle = prevProps?.style
      if (oldStyle != null && !('style' in nextProps)) {
        dom.style = {}
      }

      // add new style
      const newStyle = nextProps?.style
      if (newStyle != null) {
        dom.style = newStyle as CSSProperties | string
      }

      const nextClassName = nextProps?.class
      if (!nextClassName) {
        dom.className = ''
      } else if (typeof nextClassName === 'string') {
        dom.className = nextClassName
      }

      if ('innerHTML' in nextProps) {
        dom.setInnerHTML(nextProps.innerHTML == null || nextProps.innerHTML === false
          ? ''
          : String(nextProps.innerHTML))
      } else if ('innerHTML' in prevProps) {
        dom.setInnerHTML(null)
      }

      // Remove old properties
      Object.keys(prevProps)
        .filter(key => isProperty(key) && key !== 'innerHTML')
        .filter(isGone(prevProps, nextProps))
        .forEach(name => dom.removeAttribute(name))

      // Set new or changed properties
      Object.keys(nextProps)
        .filter(key => isProperty(key) && key !== 'innerHTML')
        .filter(isNew(prevProps, nextProps))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .forEach(name => dom.setAttribute(name, nextProps[name] as any))
    }

    function commitInstanceDom(nextInstance: Instance<ServerElement>, oldNode?: ServerElement) {
      // 移除标删元素
      removeDeletions(nextInstance)

      // 创建 dom
      if (nextInstance.domRef == null) {
        if (nextInstance.element == null) throw new Error('???')
        if (typeof nextInstance.element.type === 'string') {
          if (nextInstance.element.type === INTERNAL_TEXT_NODE_TYPE) {
            const textContent = nextInstance.element.props.textContent
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            nextInstance.domRef = ServerElement.createTextNode(textContent as string) as any
          } else if (nextInstance.element.type === INTERNAL_COMMENT_NODE_TYPE) {
            const textContent = nextInstance.element.props.textContent
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            nextInstance.domRef = ServerElement.createComment(textContent as string) as any
          } else {
            nextInstance.domRef = ServerElement.createElement(nextInstance.element.type)
          }
        }
      }

      // 更新属性
      if (nextInstance.domRef != null && nextInstance.element != null) {
        updateDomProperties(
          nextInstance.domRef,
          nextInstance.element.props,
          nextInstance.beforeElement?.props
        )
      }

      // 插入 parent
      if (nextInstance.domRef != null) {
        insertDomIntoParent(nextInstance, nextInstance.domRef, oldNode)
      }
    }

    const commitWalk = createCommitWalker<ServerElement, ServerElement>({
      commitInstanceDom,
      getNextSibling: (instance, node) => instance.domRef?.nextSibling ?? node?.nextSibling,
      getFirstChild: (instance, node) => instance.domRef?.firstChild ?? node,
    })

    commitWalk(rootInstance, rootNode, false)
  }

  try {
    while (context.nextUnitOfWork) {
      context.nextUnitOfWork = performUnitOfWork<ServerElement>(
        pluginContext,
        context.nextUnitOfWork
      )
    }

    commitDom(
      context.rootInstance.child,
      context.rootInstance.domRef?.firstChild || undefined
    )

    const html = context.rootInstance.domRef?.toChildrenString() || ''
    const snapshot = generateStateSnapshot()
    const htmlWithState = injectStateSnapshotIntoHTML(html, snapshot)
    onComplete(htmlWithState)
  } finally {
    clearSSRSignals()
  }
}

/**
 * SSR 应用实例
 *
 * @experimental hydration 相关 API 仍在积极开发中，计划在 0.8.x 完成。
 * 当前 hydrate() 功能已可用但可能存在行为变更，详见 0.8.x Roadmap。
 */
export interface SSRApp {
  /**
   * 将应用渲染为 HTML 字符串
   */
  renderToString(): Promise<string>
  /**
   * 客户端激活 SSR 输出的 HTML
   *
   * @experimental Hydration API 在 0.8.x 中可能会有破坏性变更。
   *
   * @param container 服务端渲染时使用的容器元素
   * @param options Hydrate 选项
   */
  hydrate(container: HTMLElement, options?: HydrateOptions): void
}

/**
 * 创建 SSR 应用实例
 * @param element 根组件或根元素
 */
export function createSSRApp(element: AirxElement | AirxComponent): SSRApp {
  const appContext = new PluginContext()

  const ensureAsElement = (element: AirxElement | AirxComponent): AirxElement => {
    if (typeof element === 'function') {
      return createElement(element, {})
    }
    return element
  }

  const rootElement = ensureAsElement(element)

  return {
    renderToString(): Promise<string> {
      return new Promise<string>((resolve) => {
        render(appContext, rootElement, resolve)
      })
    },

    /**
     * 激活 SSR 应用输出的 HTML，使客户端可交互。
     * 
     * @example
     * const app = createSSRApp(<App />)
     * const html = await app.renderToString()
     * container.innerHTML = html
     * app.hydrate(container)
     */
    hydrate(container: HTMLElement, options?: HydrateOptions): void {
      const logger = createLogger('SSRApp:hydrate')
      logger.debug('hydrating SSR app', { container, options })

      // Use the client-side hydrate function
      clientHydrate(rootElement, container, options)
    }
  }
}

/**
 * 将 SSR 应用渲染为 HTML 字符串
 * @param app SSR 应用实例
 */
export function renderToString(app: SSRApp): Promise<string> {
  return app.renderToString()
}

/**
 * 客户端激活 SSR 输出的 HTML
 * 
 * @stable 0.8.0
 * 
 * @example
 * const app = createSSRApp(<App />)
 * const html = await app.renderToString()
 * container.innerHTML = html
 * hydrate(html, container, app)
 * 
 * @param _html 服务端渲染的 HTML 字符串（暂未使用，DOM already in container）
 * @param container 容器元素
 * @param app SSR 应用实例
 * @param options Hydrate 选项
 */
export function hydrate(_html: string, container: HTMLElement, app: SSRApp, options?: HydrateOptions): void {
  const logger = createLogger('hydrate')
  logger.debug('top-level hydrate called')
  app.hydrate(container, options)
}

// Re-export HydrateOptions type for public API
export type { HydrateOptions } from '../browser/index.js'

