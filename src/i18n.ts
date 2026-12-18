export type Lang = 'zh' | 'en';

const STORAGE_KEY = 'photomark_lang';

const zhToEn: Record<string, string> = {
  '两者同时显示 (实际+等效)': 'Show both (actual + equivalent)',
  '镜头实际物理焦距 (默认)': 'Physical focal length (default)',
  '导出保持照片原始分辨率。': 'Exports keep the original resolution.',
  '系统字体': 'System fonts',
  '取消当前任务': 'Cancel current task',
  '正在读取原片...': 'Reading original photo...',
  '正在生成相框...': 'Generating frame...',
  '恢复所有参数为默认配置': 'Reset all settings to defaults',
  '正在编码与写入文件...': 'Encoding & writing file...',
  '正在读取文件列表...': 'Reading file list...',
  '部分照片导出失败': 'Some photos failed to export',
  '没有可导入的图片文件': 'No image files to import',
  '文件句柄缺失，请重新导入': 'File handle missing, please re-import',
  '当前没有选中任何照片': 'No photo selected',
  '列表为空，请先添加照片': 'The list is empty, add photos first',
  '已重置所有参数为默认配置': 'All settings reset to defaults',
  '已清空照片列表': 'Photo list cleared',
  '确认操作': 'Confirm action',
  '取消': 'Cancel',
  '确认': 'Confirm',
  '重置': 'Reset',
  '确定要清空照片列表吗？此操作不可撤销。': 'Clear the photo list? This action cannot be undone.',
  '已取消导出，完成 ': 'Export cancelled, completed ',
  '批量导出完成: ': 'Batch export complete: ',
  '批量导出失败: ': 'Batch export failed: ',
  '正在解析照片 EXIF...': 'Parsing photo EXIF...',
  '正在导出照片...': 'Exporting photo...',
  '正在渲染照片...': 'Rendering photo...',
  '正在写入文件...': 'Writing file...',
  '准备批量导出...': 'Preparing batch export...',
  '准备解析照片...': 'Preparing to parse photos...',
  '相框与参数配置': 'Frame & settings',
  '相机与品牌 Logo': 'Camera & brand logo',
  '相框背景': 'Frame background',
  '相框细节微调': 'Frame details',
  '自定义背景色': 'Custom background color',
  '毛玻璃模糊强度': 'Blur intensity',
  '显示品牌 Logo': 'Show brand logo',
  '自定义签名 / 备注': 'Custom signature / note',
  '焦距显示方式': 'Focal length display',
  '参数显示项': 'Displayed info',
  '装饰元素': 'Decorations',
  '帧率 / 快门装饰': 'Frame rate / shutter',
  '光学声轨波形': 'Optical sound track',
  '胶片颗粒': 'Film grain',
  '帧号': 'Frame no.',
  '张数计数': 'Exposure counter',
  '胶卷编号': 'Film code',
  'DX 条形码': 'DX barcode',
  '相邻画格': 'Adjacent frames',
  '漏光效果': 'Light leak',
  '日期压印': 'Date stamp',
  '恢复默认帧率装饰': 'Reset frame-rate decoration',
  '恢复默认帧号': 'Reset frame number',
  '恢复默认张数计数': 'Reset exposure counter',
  '恢复默认胶卷编号': 'Reset film code',
  '例如: 180.0° · 24 FPS(留空隐藏)': 'e.g. 180.0° · 24 FPS (empty hides)',
  '例如: 24A(留空隐藏)': 'e.g. 24A (empty hides)',
  '例如: 24 · EXP 36(留空显示真实 ISO)': 'e.g. 24 · EXP 36 (empty shows real ISO)',
  '例如: 5063(留空隐藏)': 'e.g. 5063 (empty hides)',
  '导出设置': 'Export settings',
  '文件名模板': 'Filename template',
  '导出当前照片': 'Export current photo',
  '批量导出全部照片': 'Export all photos',
  '照片立体阴影': 'Drop shadow',
  '自动识别 (EXIF)': 'Auto detect (EXIF)',
  '添加照片': 'Add photos',
  '照片列表': 'Photos',
  '清空列表': 'Clear list',
  '清空': 'Clear',
  '重置全部参数': 'Reset all',
  '相框模板': 'Frame templates',
  '经典底栏': 'Classic bottom bar',
  '画廊相框': 'Gallery border',
  '拍立得即显': 'Polaroid instant',
  '极简微章': 'Minimal badge',
  '纯白相框': 'White frame',
  '深黑相框': 'Dark frame',
  '毛玻璃虚化': 'Frosted blur',
  '自定义颜色': 'Custom color',
  '相机型号': 'Camera model',
  '镜头型号': 'Lens model',
  '曝光三要素': 'Exposure trio',
  '拍摄日期': 'Date taken',
  '35mm 等效焦距': '35mm equivalent',
  '边距留白': 'Padding',
  '字体大小': 'Font size',
  '圆角弧度': 'Corner radius',
  '画质': 'Quality',
  '导出格式': 'Format',
  '品牌图标': 'Brand icon',
  '取消任务': 'Cancel',
  '关闭': 'Close',
  '准备中...': 'Preparing...',
  '正在处理...': 'Processing...',
  '浅色模式': 'Light mode',
  '深色模式': 'Dark mode',
  '跟随系统': 'Follow system',
  '浅色': 'Light',
  '深色': 'Dark',
  '系统': 'System',
  '解析失败: ': 'Parse failed: ',
  '导出失败: ': 'Export failed: ',
  '成功导入 ': 'Imported ',
  '已保存 (': 'Saved (',
  '分辨率: ': 'Resolution: ',
  '共 ': 'Total ',
  '张照片': ' photo(s)',
  '张': ' photo(s)',
  '无法解码图片': 'Unable to decode image',
  '拖入照片或点击导入': 'Drop photos or click to import',
  '支持 JPG, JPEG, PNG, WebP, TIFF': 'Supports JPG, JPEG, PNG, WebP, TIFF',
  '缩小': 'Zoom out',
  '放大': 'Zoom in',
  '适应': 'Fit',
  '原图': 'Original',
  '，': ', ',
  '：': ': ',
  '可用变量: {filename} {model} {make} {lens} {date} {index} {width} {height}': 'Variables: {filename} {model} {make} {lens} {date} {index} {width} {height}',
  '例如: Photo by Alex': 'e.g. Photo by Alex',
  '切换浅色/深色/跟随系统模式': 'Toggle light / dark / system mode',
  '适应屏幕': 'Fit to screen',
  '按住查看原图': 'Hold to view original',
  '恢复默认边距': 'Reset padding',
  '恢复默认字号': 'Reset font size',
  '恢复默认圆角': 'Reset corner radius',
  '恢复默认阴影': 'Reset shadow',
  '恢复默认模糊度': 'Reset blur',
  '恢复默认主字体粗细': 'Reset main font weight',
  '恢复默认辅助字体粗细': 'Reset secondary font weight',
  '主字体粗细': 'Main font weight',
  '辅助字体粗细': 'Secondary font weight',
  '字体': 'Font',
  'Brass Mono（等宽）': 'Brass Mono (monospace)',
  'DSEG7 LCD（数码管）': 'DSEG7 LCD (digital segment)',
  '前四种为内置字体，其余来自系统。': 'The first four are bundled; the rest come from this device.',
  '数码管颜色': 'Digital segment color',
  '数码管绿': 'Digital green',
  '数码管橙': 'Digital orange',
  '数码管白': 'Digital white',
  '字体风格': 'Font style',
  '轻量仪表 · Barlow + 思源黑体': 'Engraving Lite · Barlow + Noto Sans SC',
  '仪表 · Barlow + 未来荧黑': 'Engraving · Barlow + Glow Sans',
  '数显 · Rajdhani + 未来荧黑': 'Digital · Rajdhani + Glow Sans',
  '读出 · Share Tech Mono 等宽': 'Readout · Share Tech Mono',
  '品牌 · 得意黑': 'Brand · Smiley Sans',
  '经典 · 跟随上方「字体」': 'Classic · follows the Font picker above',
  '除「经典」外，参数条文字使用内置字体，不受上方「字体」影响。': 'Except for Classic, the status strip uses bundled fonts and ignores the Font picker above.',
  '对焦屏标线（AF 括号、测光圆弧与中心对焦框）': 'Viewfinder marks (AF brackets, metering arcs & center frame)',
  '取景构图网格（OVF 网格线）': 'Viewfinder grid (OVF grid lines)',
  'Logo 大小': 'Logo size',
  '恢复默认 Logo 大小': 'Reset logo size',
  '水印垂直位置': 'Watermark position',
  '底栏高度': 'Bottom bar height',
  '居中': 'Center',
  '恢复默认位置': 'Reset position',
  '恢复默认底栏高度': 'Reset bottom bar height',
  '仅带底栏 / 标题条的模板使用此项。': 'Only frames with a footer or title bar use this.',
  '负值上移，正值下移。': 'Negative moves up, positive moves down.',
  '照片 EXIF 水印与相框': 'Photo EXIF Watermark & Frame Studio',
  '沉浸光感': 'Immersive light',
  '光感强度': 'Light intensity',
  '强': 'Strong',
  '均衡': 'Balanced',
  '弱': 'Subtle',
  '主题色': 'Accent color',
  '琥珀金': 'Amber gold',
  '曙光橙': 'Dawn orange',
  '青瓷绿': 'Celadon green',
  '远峰蓝': 'Peak blue',
  '绯红': 'Crimson',
  '展开设置面板': 'Show settings panel',
  '收起面板': 'Hide panel',
  '收起列表': 'Hide list',
  '快捷键': 'Shortcuts',
  '开启后此照片将拥有独立相框与水印配置': 'Give this photo its own frame and watermark settings',
  '画廊典藏展签': 'Museum label',
  '现代街拍配方卡': 'Street recipe card',
  '思源黑体 Noto Sans SC': 'Noto Sans SC',
  '思源宋体 Noto Serif SC': 'Noto Serif SC',
  '氛围光跟随照片': 'Ambient light follows photo',
  '松开导入照片': 'Drop to import photos',
  '支持 JPG / PNG / WebP / TIFF，可多选': 'JPG / PNG / WebP / TIFF · multi-select',
  '键盘快捷键': 'Keyboard shortcuts',
  '居中大标': 'Center brand',
  '电影宽银幕': 'Cinematic',
  '复古胶卷': 'Film roll',
  '中画幅胶片': 'Medium format',
  '反转片幻灯夹': 'Slide mount',
  '单反取景器': 'DSLR Viewfinder',
  '自定义印章 / Logo': 'Custom logo / stamp',
  '清除自定义印章': 'Clear custom stamp',
  '上传印章/Logo': 'Upload stamp / logo',
  '胶片模拟 / 配方标签': 'Film simulation label',
  '例如: Classic Chrome / Portra 400': 'e.g. Classic Chrome / Portra 400',
  '仅对当前照片生效': 'Apply to current photo only',
  '全局统一配置': 'Apply to all photos',
  '打开所在文件夹': 'Open folder',
  '切换上一张 / 下一张照片': 'Previous / next photo',
  '按住查看原图，松开恢复': 'Hold to view original, release to restore',
  '放大 / 缩小预览': 'Zoom preview in / out',
  '从列表移除当前照片': 'Remove current photo from list',
  '显示 / 隐藏本卡片': 'Show / hide this card',
  '关闭弹窗': 'Close dialog',
  '打开文件夹失败: ': 'Failed to open folder: ',
  '正在恢复上次会话...': 'Restoring last session...',
  '无 EXIF': 'No EXIF',
  ' [独立配置]': ' [own settings]',
  '已跳过 ': 'Skipped ',
  ' 张重复照片': ' duplicate photo(s)',
  '自定义 Logo 读取失败': 'Failed to read custom logo',
  '加载自定义 Logo 失败': 'Failed to load custom logo',
  '无法打开文件选择器': 'Unable to open the file picker',
  '设置保存失败': 'Failed to save settings',
  '已清除自定义 Logo': 'Custom logo cleared',
  '已启用仅对当前照片微调': 'Fine-tuning this photo only',
  // Whole-sentence keys must exist on their own: the shorter '全局统一配置'
  // entry would otherwise substring-replace inside this sentence and garble it.
  '已切换回全局统一配置': 'Switched back to global settings',
  '画布编码失败': 'Canvas encoding failed',
  '正在导出中，请稍候': 'Export in progress, please wait',
  '部分文件解析失败': 'Some files failed to parse',
  '导入失败: ': 'Import failed: ',
  ' 张照片无法解析': ' photo(s) could not be parsed',
  // Darkroom UI: inspector pages, focus mode, empty state
  '相框': 'Frame',
  '内容': 'Content',
  '光感': 'Light',
  '导出': 'Export',
  '主题模式': 'Theme',
  '沉浸模式': 'Focus mode',
  '退出沉浸模式': 'Exit focus mode',
  '退出沉浸': 'Exit focus',
  '上一张 (←)': 'Previous (←)',
  '下一张 (→)': 'Next (→)',
  '把照片拖进来，开始装裱': 'Drop photos here to start framing',
  '选择照片': 'Choose photos',
  '12 种相框模板': '12 frame templates',
  'EXIF 自动识别': 'Automatic EXIF detection',
  '原分辨率导出': 'Full-resolution export',
  '进入 / 退出沉浸模式': 'Enter / exit focus mode',
  '暗房红': 'Safelight red',
  '预览工具': 'Preview tools',
  '上一张': 'Previous',
  '下一张': 'Next',
  // Whole-sentence keys: without them the short entries ('画质', '张',
  // '自定义印章 / Logo') substring-replace inside these sentences.
  '可拖动滑杆或直接输入数值，100% 为最高画质。': 'Drag the slider or type a value; 100% is the best quality.',
  '自定义印章 / Logo 已加载': 'Custom logo / stamp loaded',
  '从列表移除照片': 'Remove photo from list',
  '确定要将当前全部参数重置为默认配置吗？': 'Reset all current settings to their defaults?',
  '部分照片导出失败: {ok} 成功, {fail} 失败': 'Some photos failed to export: {ok} succeeded, {fail} failed',
  '语言 / Language': 'Language',
  '语言': 'Language',
};

export function t(key: string, params?: Record<string, any>): string {
  let text = translateText(key);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
  }
  return text;
}

export function getStoredLang(): Lang {
  const saved = localStorage.getItem(STORAGE_KEY) as Lang | null;
  if (saved === 'zh' || saved === 'en') return saved;
  const nav = typeof navigator !== 'undefined' ? navigator.language || '' : '';
  return nav.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export function setStoredLang(lang: Lang) {
  localStorage.setItem(STORAGE_KEY, lang);
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
}

export function translateText(input: string): string {
  if (getStoredLang() === 'zh') return input;
  const keys = Object.keys(zhToEn).sort((a, b) => b.length - a.length);
  let out = input;
  for (const key of keys) {
    if (out.includes(key)) out = out.split(key).join(zhToEn[key]);
  }
  return out;
}

const originalText = new WeakMap<Text, string>();
const originalAttrs = new WeakMap<Element, Map<string, string>>();

/**
 * Subtrees holding runtime/user data (photo list, toasts, progress and confirm
 * dialogs) must be excluded from bulk substring translation: dictionary keys
 * like '张' or '取消' would otherwise rewrite filenames such as
 * "张3-取消.jpg" when switching to English. Mark them with data-i18n-skip.
 */
function isI18nSkipped(el: Element | null): boolean {
  return !!el && !!el.closest('[data-i18n-skip]');
}

export function applyLanguage() {
  const lang = getStoredLang();
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  document.title = lang === 'en' ? zhToEn['照片 EXIF 水印与相框'] : 'PhotoMark - 照片 EXIF 水印与相框';

  const skip = document.getElementById('select-language');
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;
    if (!parent) continue;
    if (skip && skip.contains(parent)) continue;
    if (isI18nSkipped(parent)) continue;
    if (!originalText.has(node)) originalText.set(node, node.nodeValue || '');
    const original = originalText.get(node)!;
    node.nodeValue = lang === 'en' ? translateText(original) : original;
  }

  const attrs = Array.from(document.querySelectorAll<HTMLElement>('[placeholder], [title], [aria-label]'));
  for (const el of attrs) {
    // Keep the language picker's own options native, but its title/aria-label
    // are still UI chrome and should follow the interface language.
    if (skip && skip !== el && skip.contains(el)) continue;
    if (isI18nSkipped(el)) continue;
    let map = originalAttrs.get(el);
    if (!map) {
      map = new Map<string, string>();
      originalAttrs.set(el, map);
    }
    for (const attr of ['placeholder', 'title', 'aria-label'] as const) {
      const current = el.getAttribute(attr);
      if (current === null) continue;
      if (!map.has(attr)) map.set(attr, current);
      const original = map.get(attr)!;
      el.setAttribute(attr, lang === 'en' ? translateText(original) : original);
    }
  }
}
