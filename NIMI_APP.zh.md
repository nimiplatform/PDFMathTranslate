# PDFMathTranslate

在自己的电脑或与之连接的浏览器中翻译科研论文，保留公式、图表和版面。单语 PDF 适合连续阅读，双语 PDF 将原文页与译文页交错排列，便于核对术语和图注。

## 翻译第一篇论文

点击窗口边缘的 **Nimi** 按钮，选择翻译模型。选择 PDF、原文语言和译文语言，然后点击**开始翻译**。页码留空表示整篇翻译，也可以填写 `1, 3-5`。对于可选中文字的 PDF，可以在**翻译选项**中选择**使用 PDF 已有文字**。检测版面和精细排版都需要版面分析模型。翻译扫描页时，请选择**检测版面和扫描文字**并配置文字识别模型。导入 Word 文档需要在处理文件的电脑上安装 LibreOffice。

在**我的文档**查看进度。翻译完成后，点击**单语 PDF** 或**双语 PDF** 另存一份。引用论文时，请对照原文核对关键术语和公式。

## 在浏览器中使用

在处理论文的电脑上保持 PDFMathTranslate 运行，在浏览器中使用同一 Nimi 账号登录。在 Nimi Home 的集成页面允许浏览器通过这台电脑上的 PDFMathTranslate 导入、翻译和下载文档，然后点击**刷新列表**。浏览器导入的文档与在电脑端直接导入的文档分别保存。

## 文件与隐私

源文件和完成的 PDF 保存在处理文档的电脑上。Windows 使用 `%APPDATA%/PDFMathTranslate Workspace/`，macOS 使用 `~/Library/Application Support/PDFMathTranslate Workspace/`。开发注册和本地安装分别关联各自的工作区。需要单独保留的译文可以导出到自己选择的目录。

Nimi 将段落交给本应用配置的文本模型；选择云端模型时，段落会发送给对应的云服务。本机版面分析处理渲染后的页面图像。首次使用某种语言时，可能需要下载字体。已停止的翻译需要重新发起。

上游由 Byaidu 和 PDFMathTranslate 贡献者开发，采用 GNU Affero 通用公共许可证第三版。[使用说明和问题反馈](https://github.com/nimiplatform/PDFMathTranslate)
