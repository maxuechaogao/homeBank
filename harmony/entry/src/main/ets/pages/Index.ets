import { webview } from '@kit.ArkWeb';

/**
 * 家庭银行主页面
 * 用一个 Web 组件加载打包在 rawfile 中的本地业务包（index.html）。
 * 业务逻辑（本体、权限、存取款、收益结算等）全部来自已验证的移动端 Web 包，
 * 数据存于 Web 组件内的 localStorage，不联网、不上传。
 */
@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  @State private pageTitle: string = '家庭银行';

  build() {
    Column() {
      Web({
        src: $rawfile('index.html'),
        controller: this.controller
      })
        // 允许 DOM Storage：业务 API 使用 localStorage 持久化数据
        .domStorageAccess(true)
        // 允许执行 JS：业务逻辑依赖
        .javaScriptAccess(true)
        // 允许访问本地文件（rawfile 内部资源）
        .fileAccess(true)
        // 图片等资源用同步渲染，避免异步加载抖动
        .imageAccess(true)
        .width('100%')
        .height('100%')
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#FFFFFFFF')
  }

  /**
   * 处理系统返回键：优先让 Web 页面内部返回，若无历史则退出应用
   */
  onBackPress(): boolean {
    try {
      if (this.controller.accessBackward()) {
        this.controller.backward();
        return true;
      }
    } catch (e) {
      // 忽略：控制器尚未就绪
    }
    return false;
  }
}
