"""Real ACP turn settlement with controlled model answers and filesystem writes."""
import base64
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.services import acp_bridge
from app.services import dialogue_delivery as delivery


class DialogueDeliveryTests(unittest.TestCase):
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPgMvoAAAF2AS0I82MqAAAAAElFTkSuQmCC")
    claim = ("小狗已经画好了！这是一只棕色的卡通小狗，有大耳朵、圆眼睛、吐着粉红舌头，"
             "脖子上戴着红色项圈和金色铃铛，尾巴翘翘的。图片已生成，你可以点击打开查看。")

    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.root = Path(workspace.name).resolve()
        self.key = "12345678-1234-4321-8765-012345678901"

    def kind(self, text):
        return delivery.requested({"conversationMode": "adaptive", "turnStartSeq": 3,
                                   "lines": [{"kind": "user", "text": text, "seq": 3},
                                             {"kind": "user", "text": "queued, unrelated message", "seq": 4}]})

    def test_only_explicit_local_deliveries_activate_verification(self):
        for text, expected in [("画一个小狗", "drawing"), ("请帮我画一幅画，保存为 PNG", "png"),
                               ("Create a PDF report", "pdf"), ("请生成Excel文件", "excel"),
                               ("导出 csv 文件", "csv"), ("给我讲一个故事", ""),
                               ("如何画一只小狗？", ""), ("用ASCII画一只小狗", ""),
                               ("Generate a prompt for a dog image", ""), ("生成面向客户的在线文档", ""),
                               ("创建一个 PDF 阅读器", ""), ("生成 SVG 代码", ""),
                               ("创建交付文件 report.md", "md"), ("创建 Word（docx）文档", "docx"),
                               ("生成图片，保存为 SVG", "svg"), ("生成PDF和CSV文件", ""),
                               ("根据PDF生成一段故事", ""), ("Create a story from a PDF", "")]:
            with self.subTest(text=text):
                self.assertEqual(self.kind(text), expected)

    def test_drawing_delivery_uses_the_requested_output_not_a_reference_or_an_embedded_image(self):
        for text, expected in [
            ("画一朵花，html格式", "html"), ("生成一张海报，HTML 格式", "html"),
            ("画一朵花，HTML 内嵌 SVG", "html"), ("Draw a flower in HTML", "html"),
            ("画一朵花，HTML+CSS", "html"), ("画一朵花，HTML 格式，使用 SVG 绘制", "html"),
            ("画一朵花，HTML+CSS+SVG", "html"), ("画一朵花，不要 PNG 格式，用 SVG", "svg"),
            ("画一朵花，HTML+SVG", "html"), ("画一朵花，网页格式，使用这张png作为背景", "html"),
            ("画一朵花，做成一个网页", "html"), ("绘制一个户型平面图", "html"),
            ("Draw a flower in HTML with inline SVG", "html"), ("Draw a flower using HTML", "html"),
            ("画一朵花，保存为 花.html", "html"), ("画一朵花，HTML 和 PNG 各一份", "html+png"),
            ("画一朵花，不要图片，只要html", "html"), ("画一朵花，不用PNG，只要HTML", "html"),
            ("画一朵花 html", "html"), ("Draw a flower as a single HTML file", "html"),
            ("Draw a flower in a standalone HTML file", "html"), ("Draw a flower using HTML, CSS and SVG.", "html"),
            ("Could you draw a flower in HTML?", "html"), ("Draw a flower, HTML code only", ""),
            ("分别输出 HTML 和 SVG 文件", "html+svg"), ("export both HTML and PNG", "html+png"),
            ("画一朵花，分别输出 SVG 和 HTML", "html+svg"), ("画一朵花，HTML 格式，不要生成 PNG", "html"),
            ("画一朵花，用 HTML 和 SVG 做成一个网页", "html"),
            ("Draw a flower using HTML and SVG in a single HTML file.", "html"),
            ("画一朵花，用 HTML 绘制，分别画红蓝两色，导出 PNG", "png"),
            ("比较 HTML 和 PNG，分别有什么用途", ""), ("Tell me about both HTML and PNG", ""),
            ("画一朵花，HTML 作为参考", "image"), ("画一朵花，参考 flower.png，输出 HTML", "html"),
            ("画一朵花，参考上传的 PNG 文件生成一个 HTML 页面", "html"), ("画一朵花，HTML 格式，PNG 作为参考", "html"),
            ("画一朵花，HTML 格式，使用内联 SVG", "html"), ("Draw a flower as a standalone HTML file with SVG.", "html"),
            ("画一朵花，HTML 格式，SVG 绘制", "html"), ("画一朵花，用 HTML 画布，导出 SVG", "svg"),
            ("Draw a flower in HTML and export SVG.", "svg"),
            ("画一朵花，HTML 格式，不要 PNG", "html"), ("画一张关于 HTML 的海报", "image"),
            ("画一朵花，保存为 flower.htm", "html"), ("画一朵花，参考 flower.html", "image"),
            ("Draw a poster about index.html", "image"),
            ("Draw an apple using ref.png, save as apple.html", "html"),
            ("画一个苹果，保存为 foo.html；附图 logo.svg", "html"),
            ("画一个苹果，用 HTML 画布导出 apple.svg", "svg"),
            ("画一个苹果，分别输出 HTML 和 PNG 文件，在页面内嵌 SVG", "html+png"),
            ("Draw a cat, save cat.jpg and cat.html", "html+jpeg"),
            ("Draw an apple with a PNG texture, save as apple.svg.", "svg"),
            ("画一个苹果，PNG 或 JPG 都可以", "image"),
            ("画一张图，生成单页海报", "image"),
            ("画一幅苹果插画", "drawing"), ("Draw an illustration of a cat", "drawing"),
            ("画一个苹果，导出 HTML 和 PNG", "html+png"),
            ("画一个苹果，导出 HTML，内嵌 SVG", "html"),
            ("画一个苹果，导出 HTML，如果方便再导出 PNG", "html"),
            ("画一个苹果，使用 HTML Canvas 导出 PNG", "png"),
            ("画一个苹果，使用 HTML，用 PNG 格式", "png"),
            ("画一张 PNG 图片，使用 HTML Canvas 绘制", "png"),
            ("Draw a PNG image using HTML Canvas.", "png"),
            ("画一个苹果，用 HTML 画布生成 PNG 文件", "png"),
            ("画一个苹果，输出一个内嵌 SVG 的 HTML 页面", "html"),
            ("画一个苹果，保存为带 SVG 的 HTML 文件", "html"),
            ("画一个苹果，做成网页，不要生成文件", ""),
            ("画一个苹果，做成HTML，不要生成文件，只给代码", ""),
            ("画一个苹果，分别输出 HTML 文件和 PNG 文件", "html+png"),
            ("Draw an apple, export an HTML file and a PNG file", "html+png"),
            ("Draw an apple in HTML, do not export a PNG.", "html"),
            ("Draw an apple with HTML as PNG", "png"),
            ("画一个苹果，使用内联 SVG 的单页", "html"),
            ("画一朵花，不要 HTML 格式", "image"), ("画一朵花，用 HTML 画布，导出 PNG", "png"),
            ("Draw a flower as PNG from a reference HTML file", "png"),
            ("画一朵花，导出 PDF", "pdf"), ("画一朵花，保存为 SVG", "svg"),
            ("画一张户型图", "html"), ("Draw a house floor plan as SVG", "svg"),
            ("画一张住宅平面图，导出 PDF", "pdf"), ("绘制办公室平面图", "drawing"),
            ("画一朵花，只要 HTML 代码", ""), ("画一朵花，直接给HTML源码，不用保存文件", ""),
            ("创建 HTML 网页", ""),
        ]:
            with self.subTest(text=text):
                self.assertEqual(self.kind(text), expected)

    def test_shared_drawing_intents(self):
        fixture = Path(__file__).resolve().parents[1] / "client/tests/fixture/drawing-intents.json"
        if not fixture.is_file():
            self.skipTest("Shared client fixtures not included in this checkout")
        for case in json.loads(fixture.read_text(encoding="utf-8")):
            with self.subTest(prompt=case["prompt"]):
                kind = self.kind(case["prompt"])
                intent = "both" if "+" in kind else "html" if kind == "html" else "image" if kind else ""
                self.assertEqual(intent, case["expected"])

    def run_turn(self, replies, text="画一个小狗", allow=True, read_only=False):
        with patch.dict(os.environ, {"SODUWORK_APPROVAL_CHANNEL": "", "SODUWORK_RUNNER_INPUT_IMAGES": ""}):
            bridge = acp_bridge.AcpBridge([], str(self.root), "dsh", "readonly" if read_only else "workspace")
        bridge.expected_chat_file = self.kind(text)
        bridge.delivery_workspace_key = self.key
        bridge.access.channel = {"token": "fixture-only"}
        self.prompts, self.events = [], []

        def call(method, params):
            if method == "initialize":
                return {"protocolVersion": 1}
            if method == "session/new":
                return {"sessionId": "native-dsh"}
            self.assertEqual(method, "session/prompt")
            self.assertEqual(params["sessionId"], "native-dsh")
            self.prompts.append(params["prompt"][0]["text"])
            step = replies[len(self.prompts) - 1]
            answer = step(bridge) if callable(step) else step
            bridge._update({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": answer}}, same_session=True)
            bridge._update({"sessionUpdate": "plan", "entries": [{"content": "Done", "status": "completed"}]}, same_session=True)
            return {"stopReason": "end_turn"}

        def control(_path, message):
            return {"continue": allow} if message["stage"] == "answer-continuation" else {}

        with patch.object(bridge, "start"), patch.object(bridge.access, "apply"), \
                patch.object(bridge, "request", side_effect=call), patch.object(bridge.access, "call", side_effect=control), \
                patch.object(bridge.access, "path", side_effect=lambda _root, path, **_args: path), \
                patch.object(acp_bridge, "_emit", side_effect=self.events.append):
            return bridge.run(text)

    def test_html_drawing_accepts_the_page_without_retrying_or_accepting_an_image_instead(self):
        draft = self.root / ".soduwork-drafts" / self.key
        draft.mkdir(parents=True)
        request = "画一朵花，html格式"

        def write_page(bridge):
            bridge._write_text_file({"sessionId": "native-dsh", "path": str(draft / "flower.html"),
                                     "content": "<!doctype html><html><body><svg></svg></body></html>"})
            return "已生成 [flower.html](flower.html)"

        self.assertEqual(self.run_turn([write_page], text=request), 0)
        self.assertEqual(self.prompts, [request])
        before = delivery.inventory(self.root, self.key, self.kind(request))
        image = draft / "flower.svg"
        image.write_text('<svg xmlns="http://www.w3.org/2000/svg"><circle r="20"/></svg>')
        self.assertEqual(delivery.assess(self.root, self.key, self.kind(request), before, "已生成 flower.svg", {image}),
                         ([], delivery.CORRECTION))

    def test_visual_html_can_be_the_delivered_drawing_even_without_format_hints(self):
        draft = self.root / ".soduwork-drafts" / self.key
        draft.mkdir(parents=True)
        page = draft / "apple.html"
        for request in ("画一个苹果html", "画一个苹果 html", "画一个苹果", "画一幅苹果插画"):
            for answer in ("已生成 [网页](apple.html)", "完成。[apple.html](apple.html) 是手绘 SVG 苹果。"):
                with self.subTest(request=request, answer=answer):
                    def draw(_):
                        page.write_text("<!doctype html><html><svg><circle/></svg></html>", encoding="utf-8")
                        return answer
                    self.assertEqual(self.run_turn([draw], text=request, allow=False), 0)
                    self.assertEqual(self.prompts, [request])
                    with self.assertRaises(acp_bridge.DeliveryError):
                        self.run_turn([answer], text=request, allow=False)
                    page.unlink()

    def test_page_fallback_needs_visual_content_and_cannot_replace_an_export(self):
        before = delivery.inventory(self.root, "", "drawing")
        page = self.root / "apple.html"
        answer = "完成。[网页](apple.html)"
        for body in ("Report", "<!-- <svg> -->", "<img src='ref.jpg'>", "<script>const tag = '<svg>'</script>"):
            page.write_text("<html>" + body + "</html>")
            self.assertTrue(delivery.assess(self.root, "", "drawing", before, answer, set())[1])
        page.write_text("<html><canvas></canvas></html>")
        self.assertTrue(delivery.assess(self.root, "", "drawing", before, "已生成文件", {page})[1])
        for prompt in ("画一个苹果，导出 PNG", "画一个苹果，参考 apple.html", "画一个苹果，不要 HTML 格式",
                       "画一个苹果，保存为 apple.html 和 apple.png", "画一张图片"):
            with self.subTest(prompt=prompt):
                self.assertTrue(delivery.assess(self.root, "", self.kind(prompt), before, answer, set())[1])

    def test_page_format_and_verified_writes_do_not_depend_on_success_phrasing(self):
        draft = self.root / ".soduwork-drafts" / self.key
        draft.mkdir(parents=True)
        page = draft / "apple.html"

        def save(bridge):
            bridge._write_text_file({"sessionId": "native-dsh", "path": str(page),
                                     "content": "<html><body>Apple</body></html>"})
            return "浏览器里打开试试看。"

        for request in ("画一个苹果，保存在 apple.html 里", "画一个苹果，放到网页上",
                        "画一个苹果，做成 HTML，别导出 PNG", "画一个苹果，做成 HTML，不是 PNG"):
            with self.subTest(request=request):
                self.assertEqual(self.run_turn([save], text=request, allow=False), 0)
                self.assertEqual(self.events[-1]["part"]["text"], "[apple.html](apple.html)")
                self.assertEqual(self.prompts, [request])

    def test_export_pair_needs_both_products_even_with_a_short_answer(self):
        draft = self.root / ".soduwork-drafts" / self.key
        draft.mkdir(parents=True)

        def export(bridge, files):
            for ext in files:
                path = draft / f"apple.{ext}"
                path.write_bytes(self.png if ext == "png" else b"<html><svg></svg></html>")
                bridge.chat_file_writes.add(path)
            return "请查收。"

        for request in ("画一个苹果，导出 HTML 和 PNG 两个文件", "画一个苹果，输出 HTML，另存一份 PNG"):
            for only in ("png", "html"):
                with self.subTest(request=request, only=only), self.assertRaises(acp_bridge.DeliveryError):
                    self.run_turn([lambda b: export(b, [only])], text=request, allow=False)
            self.assertEqual(self.run_turn([lambda b: export(b, ["png", "html"])], text=request, allow=False), 0)

    def test_linked_product_must_match_the_current_write(self):
        draft = self.root / ".soduwork-drafts" / self.key
        draft.mkdir(parents=True)
        request = "画一个苹果，保存为 apple.html"
        (draft / "apple.html").write_text("<html>Old</html>")

        def save(bridge, name):
            bridge._write_text_file({"sessionId": "native-dsh", "path": str(draft / name),
                                     "content": "<html>Apple</html>"})
            return "[打开](apple.html)"

        for other in ("other.html", "other.htm"):
            with self.subTest(other=other), self.assertRaises(acp_bridge.DeliveryError):
                self.run_turn([lambda b: save(b, other)], text=request, allow=False)
        self.assertEqual(self.run_turn([lambda b: save(b, "apple.html")], text=request, allow=False), 0)

    def test_declaring_one_export_does_not_hide_a_verified_write_of_the_other(self):
        page, image = self.root / "apple.htm", self.root / "apple.png"
        page.write_text("<html>Apple</html>")
        image.write_bytes(self.png)
        for linked, other in ((page, image), (image, page)):
            links, issue = delivery.assess(self.root, "", "html+png", {}, f"[作品]({linked.name})", {other})
            self.assertEqual((links, issue), ([f"[{other.name}]({other.name})"], ""))

    def test_native_visual_write_requires_valid_bytes_even_with_a_short_answer(self):
        draft = self.root / ".soduwork-drafts" / self.key
        draft.mkdir(parents=True)

        def save(bridge):
            bridge._write_text_file({"sessionId": "native-dsh", "path": str(draft / "apple.png"),
                                     "content": "invalid bytes"})
            return "请查收。"

        with self.assertRaises(acp_bridge.DeliveryError):
            self.run_turn([save], text="画一个苹果，导出 PNG", allow=False)

    def test_negative_wording_cannot_make_a_page_satisfy_a_requested_png(self):
        request = "画一个苹果，用 HTML 绘制，导出 PNG"
        draft = self.root / ".soduwork-drafts" / self.key
        draft.mkdir(parents=True)

        def save(bridge, answer):
            bridge._write_text_file({"sessionId": "native-dsh", "path": str(draft / "apple.html"),
                                     "content": "<html><svg></svg></html>"})
            return answer

        for answer in ("未能生成 PNG，先看 [网页](apple.html)。", "未能生成 PNG。", "请查收。", "要换个颜色吗？"):
            with self.subTest(answer=answer), self.assertRaises(acp_bridge.DeliveryError):
                self.run_turn([lambda b: save(b, answer)], text=request, allow=False)
        self.assertEqual(self.run_turn(["未能生成 PNG。"], text=request, allow=False), 0)

    def test_reference_links_neither_require_nor_prove_a_drawing_delivery(self):
        for name, data in (("cat.html", b"<html><svg></svg></html>"), ("cat.png", self.png)):
            for label in ("参考文件", "Reference"):
                link = f"[{label}]({name})"
                self.assertEqual(delivery.assess(self.root, "", "drawing", {}, link, set()), ([], ""))
                target = self.root / name
                target.write_bytes(data)
                self.assertEqual(delivery.assess(self.root, "", "drawing", {}, link, {target}), ([], ""))
                self.assertTrue(delivery.assess(self.root, "", "drawing", {}, "已生成。 " + link, {target})[1])
                target.unlink()

    def test_unmodified_native_write_record_does_not_revive_old_outputs(self):
        page = self.root / "apple.html"
        page.write_text("<html>Old</html>")
        before = delivery.inventory(self.root, "", "html")
        self.assertTrue(delivery.assess(self.root, "", "html", before, "[网页](apple.html)", {page})[1])

    def test_replaced_native_image_cannot_satisfy_a_declared_product(self):
        saved = self.root / "apple.png"
        saved.write_bytes(self.png)
        for kind, answer in (("png", "[图](apple.png)"), ("png", "已生成图片。"), ("html+png", "请查收。")):
            with self.subTest(kind=kind, answer=answer):
                self.assertTrue(delivery.assess(self.root, "", kind, {}, answer, {saved},
                                                image_digests={saved: b"old"})[1])

    def test_dsh_present_declaration_requires_a_fresh_file_and_successful_root_call(self):
        draft = self.root / ".soduwork-drafts" / self.key
        draft.mkdir(parents=True)
        page = draft / "apple.html"
        path = str(page)

        def deliver(bridge, *, name="present", success=True, same=True, write=True):
            if write:
                page.write_text("<html><svg></svg></html>")
            bridge._update({"sessionUpdate": "tool_call", "toolCallId": "t", "title": name,
                            "name": name, "status": "in_progress"}, same_session=same)
            bridge._update({"sessionUpdate": "tool_call_update", "toolCallId": "t",
                            "status": "completed" if success else "failed",
                            "rawOutput": {"output": "Presented " + path, "isError": not success},
                            "_meta": {"dsh": {"toolResult": {"value": {"files": [{"path": path}]}}}}},
                           same_session=same)
            return "已生成网页。"

        self.assertEqual(self.run_turn([deliver], allow=False), 0)
        self.assertEqual(self.events[-1]["part"]["text"], "[apple.html](apple.html)")
        for params in ({"write": False}, {"name": "read"}, {"success": False}, {"same": False}):
            with self.subTest(params=params), self.assertRaises(acp_bridge.DeliveryError):
                self.run_turn([lambda bridge: deliver(bridge, **params)], allow=False)
        with self.assertRaises(acp_bridge.DeliveryError):
            self.run_turn([deliver], text="画一个苹果，导出 PNG", allow=False)
        with self.assertRaises(acp_bridge.DeliveryError):
            self.run_turn([deliver], read_only=True)

    def test_page_completion_with_a_local_link_requires_an_actual_file(self):
        request = "画一朵花，HTML 格式"
        answer = "已完成。[打开花朵](flower.html)"
        follow_up = "已完成。[作品](apple.html)，你还想调整颜色吗？"
        self.assertEqual(delivery.assess(self.root, "", "html", {}, follow_up, set()), ([], delivery.CORRECTION))
        self.assertEqual(delivery.assess(self.root, "", "html", {}, follow_up, set(), correcting=True),
                         ([], delivery.CORRECTION))
        with self.assertRaises(acp_bridge.DeliveryError):
            self.run_turn([answer], text=request, allow=False)
        for reply in ("是否参考 [文件](flower.html)？", "已完成。[参考](https://example.org/flower.html)", "已完成。"):
            self.assertEqual(self.run_turn([reply], text=request, allow=False), 0)
        self.assertEqual(self.run_turn([answer], text="你好", allow=False), 0)

    def test_separate_page_and_image_each_require_a_valid_file(self):
        draft = self.root / ".soduwork-drafts" / self.key
        draft.mkdir(parents=True)
        request = "画一朵花，分别输出 HTML 和 SVG 文件"

        def save(bridge, *suffixes):
            for ext in suffixes:
                bridge._write_text_file({"sessionId": "native-dsh", "path": str(draft / ("flower." + ext)),
                                         "content": "<html><body>Flower</body></html>" if ext == "html" else "<svg/>"})
            return "已生成文件"

        for suffix in ("svg", "html"):
            with self.subTest(suffix=suffix), self.assertRaises(acp_bridge.DeliveryError):
                self.run_turn([lambda bridge: save(bridge, suffix)], text=request, allow=False)
        self.assertEqual(self.run_turn([lambda bridge: save(bridge, "svg", "html")], text=request), 0)
        self.assertEqual(self.prompts, [request])

    def test_published_scratch_image_only_fulfills_the_image_part_of_a_pair(self):
        scratch = self.root / "scratch"
        scratch.mkdir()
        request = "画一朵花，HTML 和 PNG 各一份"

        def publish(bridge, name, page=False):
            source = scratch / name
            bridge.scratch_images = delivery.OpenCodeScratchImages(scratch, bridge.expected_chat_file)
            source.write_bytes(self.png)
            bridge.scratch_images.observe({"sessionUpdate": "tool_call", "toolCallId": "read", "kind": "read",
                                            "rawInput": {"filePath": str(source)}, "status": "completed"})
            if page:
                path = self.root / ".soduwork-drafts" / self.key / "flower.html"
                bridge._write_text_file({"sessionId": "native-dsh", "path": str(path), "content": "<html>Flower</html>"})
            return "已生成 " + name

        with self.assertRaises(acp_bridge.DeliveryError):
            self.run_turn([lambda bridge: publish(bridge, "flower.png")], text=request, allow=False)
        self.assertTrue((self.root / ".soduwork-drafts" / self.key / "flower.png").is_file())
        self.assertEqual(self.run_turn([lambda bridge: publish(bridge, "pair.png", True)], text=request), 0)
        self.assertEqual(self.prompts, [request])

    def test_screenshot_claim_is_recovered_once_and_real_writes_receive_links(self):
        draft = self.root / ".soduwork-drafts" / self.key
        draft.mkdir(parents=True)
        sibling = draft.with_name("aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb")
        sibling.mkdir()
        (sibling / "prior.svg").write_text("<svg/>")
        (draft / "old.svg").write_text("<svg/>")

        def draw(bridge):
            for name in ("小狗.svg", "puppy (2).svg"):
                bridge._write_text_file({"sessionId": "native-dsh", "path": str(draft / name),
                                         "content": '<svg xmlns="http://www.w3.org/2000/svg"><circle r="20"/></svg>'})
            (draft / "unrelated.svg").write_text("<svg/>")
            return self.claim

        self.assertEqual(self.run_turn([self.claim, draw]), 0)
        self.assertEqual(self.prompts, ["画一个小狗", delivery.CORRECTION])
        text = self.events[-1]["part"]["text"]
        self.assertIn("%E5%B0%8F%E7%8B%97.svg", text)
        self.assertIn("puppy%20%282%29.svg", text)
        self.assertNotRegex(text, "old|prior|unrelated")

    def test_repeated_false_claims_or_empty_repair_are_terminal_errors(self):
        for second in (self.claim, "", "[打开图片](missing.png)"):
            with self.subTest(second=second), self.assertRaisesRegex(acp_bridge.BridgeError, "未能.*核实"):
                self.run_turn([self.claim, second])
            self.assertEqual(len(self.prompts), 2)

    def test_clarification_unavailable_tools_and_unrelated_chat(self):
        for answer in ("希望画成什么风格？", "当前工具无法生成图片。"):
            self.assertEqual(self.run_turn([answer]), 0)
            self.assertEqual(len(self.prompts), 1)
        self.assertEqual(self.run_turn([self.claim], text="解释这句话"), 0)
        self.assertEqual(self.run_turn([self.claim, "当前工具无法生成图片。"]), 0)
        with self.assertRaisesRegex(acp_bridge.BridgeError, "未能.*核实"):
            self.run_turn([self.claim], read_only=True)
        self.assertEqual(len(self.prompts), 1)
        with self.assertRaisesRegex(acp_bridge.BridgeError, "未能.*核实"):
            self.run_turn([self.claim], allow=False)
        self.assertEqual(len(self.prompts), 1)

    def test_named_file_must_be_fresh_and_in_the_requested_format_and_namespace(self):
        draft = self.root / ".soduwork-drafts" / self.key
        draft.mkdir(parents=True)
        (draft / "brief.pdf").write_bytes(b"%PDF-1.4")
        before = delivery.inventory(self.root, self.key, "pdf")
        (draft / "brief.svg").write_text("<svg/>")
        (self.root / "brief.pdf").write_bytes(b"%PDF-1.4")
        answer = "I created the PDF report: [brief](.soduwork-drafts/%s/brief.pdf)" % self.key
        self.assertEqual(delivery.assess(self.root, self.key, "pdf", before, answer, set()), ([], delivery.CORRECTION))
        (draft / "brief.pdf").write_bytes(b"%PDF-1.5 updated")
        self.assertEqual(delivery.assess(self.root, self.key, "pdf", before, answer, set()), ([], ""))
        self.assertEqual(delivery.assess(self.root, self.key, "pdf", before,
                         "报告已生成，但无法在线预览。[下载](./brief.pdf)", set()), ([], ""))
        bad_link = "报告已生成。[brief.pdf](https://example.test/missing.pdf)"
        self.assertEqual(delivery.assess(self.root, self.key, "pdf", before, bad_link, set()),
                         ([], delivery.LINK_REQUEST))
        self.assertEqual(delivery.assess(self.root, self.key, "pdf", before, bad_link, {draft / "brief.pdf"}),
                         (["[brief.pdf](brief.pdf)"], ""))

    def test_incomplete_inventory_never_replays_a_request(self):
        with patch.object(delivery, "_LIMIT", 0):
            draft = self.root / ".soduwork-drafts" / self.key
            draft.mkdir(parents=True)
            (draft / "prior.svg").write_text("<svg/>")
            self.assertEqual(self.run_turn([self.claim]), 0)
        self.assertEqual(len(self.prompts), 1)

    def test_text_written_with_an_image_extension_does_not_become_a_preview(self):
        before = delivery.inventory(self.root, "", "png")
        target = self.root / "puppy.png"
        target.write_text("<svg/>")
        links, issue = delivery.assess(self.root, "", "png", before, self.claim, {target})
        self.assertEqual(links, [])
        self.assertEqual(issue, delivery.LINK_REQUEST)

    def test_completed_native_read_publishes_a_fresh_scoped_image_without_overwriting(self):
        raw = self.png
        scratch = self.root / "private" / "opencode"
        scratch.mkdir(parents=True)
        target = scratch / "地图 (2).png"
        foreign = scratch.parent / "other.png"
        stale = scratch / "old.png"
        stale.write_bytes(raw)
        collector = delivery.OpenCodeScratchImages(scratch, "image")
        target.write_bytes(raw)
        foreign.write_bytes(raw)
        invalid = scratch / "bad.png"
        invalid.write_bytes(raw[:30])
        draft = self.root / ".soduwork-drafts" / self.key
        draft.mkdir(parents=True)
        (draft / target.name).write_text("previous result")

        def read(source, status):
            collector.observe({"sessionUpdate": "tool_call", "toolCallId": "read-1",
                               "kind": "read", "rawInput": {"filePath": str(source)}})
            collector.observe({"sessionUpdate": "tool_call_update", "toolCallId": "read-1", "status": status})

        for path, status in [(target, "failed"), (stale, "completed"), (foreign, "completed"), (invalid, "completed")]:
            read(path, status)
            self.assertEqual(collector.publish(self.root, self.key, path.name), ([], False))
        read(target, "completed")
        self.assertEqual(collector.publish(self.root, self.key, "[地图 (2).png](https://example.test/stock.png)"), ([], False))
        links, published = collector.publish(self.root, self.key, "[打开](%E5%9C%B0%E5%9B%BE%20%282%29.png)")
        self.assertTrue(published)
        self.assertEqual(links, ["[地图 (2)-1.png](%E5%9C%B0%E5%9B%BE%20%282%29-1.png)"])
        self.assertEqual((draft / "地图 (2)-1.png").read_bytes(), raw)
        self.assertEqual((draft / target.name).read_text(), "previous result")
        self.assertEqual(target.read_bytes(), raw)
        self.assertEqual(collector.publish(self.root, self.key, "[打开](%E5%9C%B0%E5%9B%BE%20%282%29.png)"),
                         (links, True))
        self.assertEqual(len(list(draft.iterdir())), 2)

        # The previous turn already has these same pixels under the same name.
        new = delivery.OpenCodeScratchImages(scratch, "png")
        collector = new
        read(target, "completed")
        target.write_bytes(raw + b"changed")
        self.assertEqual(new.publish(self.root, self.key, target.name), ([], False))
        target.write_bytes(raw)
        new_time = new.before[target.name][2] + 2_000_000_000
        os.utime(target, ns=(new_time, new_time))
        read(target, "completed")
        new_links, published = new.publish(self.root, self.key, target.name)
        self.assertTrue(published)
        self.assertNotEqual(new_links, links)
        self.assertEqual((draft / "地图 (2)-2.png").read_bytes(), raw)

    def test_description_only_links_a_verified_current_write_once(self):
        draft = self.root / ".soduwork-drafts" / self.key
        draft.mkdir(parents=True)
        before = delivery.inventory(self.root, self.key, "svg")
        saved = draft / "eclipse.svg"
        saved.write_text('<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>')
        (draft / "unrelated.svg").write_bytes(saved.read_bytes())
        self.assertEqual(delivery.assess(self.root, self.key, "svg", before, "A lunar eclipse.", {saved}),
                         (["[eclipse.svg](eclipse.svg)"], ""))
        with patch.object(delivery, "_LIMIT", 0):
            self.assertEqual(delivery.assess(self.root, self.key, "svg", None, "A lunar eclipse.", {saved}),
                             (["[eclipse.svg](eclipse.svg)"], ""))
        self.assertEqual(delivery.assess(self.root, self.key, "svg", before, "[View](eclipse.svg)", {saved}), ([], ""))
        self.assertEqual(delivery.assess(self.root, self.key, "svg", before, "A lunar eclipse.", set()), ([], ""))
        saved.write_text("invalid")
        self.assertEqual(delivery.assess(self.root, self.key, "svg", before, "A lunar eclipse.", {saved}),
                         ([], delivery.LINK_REQUEST))

    def test_completed_read_cannot_publish_an_in_place_change_before_open(self):
        target = self.root / "receipt.png"
        target.write_bytes(b"original")
        meta = target.stat()
        stamp = meta.st_ino, meta.st_size, meta.st_mtime_ns
        native_open = os.open

        def open_after_change(path, flags):
            target.write_bytes(b"replaced")
            changed = meta.st_mtime_ns + 2_000_000_000
            os.utime(target, ns=(changed, changed))
            return native_open(path, flags)

        with patch.object(os, "open", side_effect=open_after_change):
            with self.assertRaisesRegex(ValueError, "replaced"):
                delivery.codex_generated_image._read_package_file(target, expected_stamp=stamp)
