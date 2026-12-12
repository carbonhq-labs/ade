"""Run with a graphical display: python3 -m unittest discover -s apps/island/linux."""
import importlib.util
import tempfile
from types import SimpleNamespace
import time
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('island', Path(__file__).with_name('island.py'))
island = importlib.util.module_from_spec(spec)
spec.loader.exec_module(island)


def drain():
    until = time.monotonic() + .2
    while time.monotonic() < until:
        while island.Gtk.events_pending():
            island.Gtk.main_iteration_do(False)
        time.sleep(.005)


class FakeWire:
    def __init__(self, *_):
        self.calls = []

    def call(self, cmd, args=None):
        self.calls.append((cmd, args))
        if cmd == 'list_session_index_items':
            return [dict(sessionId='s1', title='Existing', cwd='/tmp', harness='codex',
                         model='gpt-5', permissionMode='manual', effort='high')]
        if cmd == 'agent_availability':
            return [dict(harness='codex', label='Codex', available=True)]
        if cmd == 'list_models':
            return [dict(id='gpt-5', label='GPT-5', efforts=['low', 'high'],
                         defaultEffort='high', supportsFast=True)]
        if cmd == 'list_projects':
            return [dict(path='/tmp', name='Project')]
        if cmd == 'get_session_by_id':
            return dict(events=[dict(payload=dict(type='assistant_text', text='Hello'))])
        if cmd == 'cut_transcription':
            return dict(kind='text', value='Before')
        if cmd == 'stop_transcription':
            return dict(kind='text', value='Dictated words')
        return None


class CompanionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.patches = [patch.object(island, 'HOME', Path(self.tmp.name)),
                        patch.object(island, 'Wire', FakeWire),
                        patch.object(island.GLib, 'timeout_add_seconds', lambda *_: 0),
                        patch.object(island.Island, 'control', lambda _: None),
                        patch.object(island.Island, 'keyboard', lambda _: None),
                        patch.object(island.Island, 'notify', lambda *_: None)]
        for p in self.patches:
            p.start()
        self.app = island.Island()
        self.app.refresh()
        drain()

    def tearDown(self):
        self.app.destroy()
        for p in reversed(self.patches):
            p.stop()
        self.tmp.cleanup()

    def test_existing_session_uses_its_configuration_and_ordered_images(self):
        self.assertEqual(self.app.sessions_pick.get_active_id(), 's1')
        self.assertEqual(self.app.transcript.get_text(), 'Hello')
        self.app.rows = [('text', 'Look here'), ('image', '/tmp/shot.png'), ('text', 'Fix this')]
        self.app.send()
        drain()
        args = next(args for cmd, args in self.app.wire.calls if cmd == 'send_msg')
        self.assertEqual(args['sessionId'], 's1')
        self.assertEqual(args['harness'], 'codex')
        self.assertFalse(args['isNewSession'])
        self.assertEqual(args['prompt'], 'Look here\n\n[Image 1]\n\nFix this')
        self.assertEqual(args['attachmentPaths'], ['/tmp/shot.png'])
        self.assertEqual(self.app.rows, [])

    def test_new_session_and_dictation(self):
        self.app.sessions_pick.set_active_id('new')
        self.app.dictate()
        drain()
        self.assertTrue(self.app.recording)
        self.app.dictate()
        drain()
        self.assertEqual(self.app.rows, [('text', 'Dictated words')])
        self.app.send()
        drain()
        args = next(args for cmd, args in self.app.wire.calls if cmd == 'send_msg')
        self.assertTrue(args['isNewSession'])
        self.assertEqual(args['harness'], 'codex')
        self.assertEqual(args['model'], 'gpt-5')
        self.assertEqual(args['cwd'], '/tmp')
        self.assertEqual(args['permissionMode'], 'manual')

    def test_draft_keeps_new_session_choices(self):
        self.app.sessions_pick.set_active_id('new')
        drain()
        self.assertEqual(self.app.efforts.get_active_id(), 'high')
        self.app.efforts.set_active_id('low')
        self.app.stance.set_active_id('auto')
        self.app.fast.set_active(True)
        self.app.entry.get_buffer().set_text('Save this')
        self.app.send(draft=True)
        drain()
        draft = next(args['draft'] for cmd, args in self.app.wire.calls if cmd == 'create_draft')
        self.assertEqual((draft['prompt'], draft['projectPath']), ('Save this', '/tmp'))
        self.assertEqual((draft['effort'], draft['permissionMode']), ('low', 'auto'))
        self.assertTrue(draft['useWorktree'] and draft['fast'])
        self.assertEqual(self.app.rows, [])

    def test_draft_never_drops_files(self):
        self.app.rows = [('image', '/tmp/shot.png')]
        self.app.send(draft=True)
        self.assertEqual(self.app.rows, [('image', '/tmp/shot.png')])
        self.assertNotIn('create_draft', [cmd for cmd, _ in self.app.wire.calls])

    def test_adopt_selection_does_not_redirect_a_draft(self):
        self.app.sessions_pick.set_active_id('new')
        drain()
        old = self.app.wire.call
        def call(cmd, args=None):
            return 's1' if cmd == 'selected_session' else old(cmd, args)
        with patch.object(self.app.wire, 'call', call):
            self.app.rows = [('text', 'Draft')]
            self.app.toggle()
            drain()
            self.assertEqual(self.app.sessions_pick.get_active_id(), 'new')
            self.app.dismiss()
            self.app.rows.clear()
            self.app.toggle()
            drain()
            self.assertEqual(self.app.sessions_pick.get_active_id(), 's1')

    def test_ask_preserves_input_until_successful_reply(self):
        ask = dict(sessionId='s1', payload=dict(type='questions_asked', requestId='r1', questions=[
            dict(question='Which?', multiSelect=True, freeText=True,
                 options=[dict(label='A'), dict(label='B')])]))
        self.app.event('live_state', dict(asks=[ask]))
        children = self.app.card.get_children()
        entry = next(c for c in children if isinstance(c, island.Gtk.Entry))
        entry.set_text('My answer')
        self.app.render_card()
        self.assertEqual(entry.get_text(), 'My answer')
        children[-1].clicked()
        drain()
        args = next(args for cmd, args in self.app.wire.calls if cmd == 'answer_questions')
        self.assertEqual(args['answers'], {'Which?': 'My answer'})
        self.assertEqual(self.app.asks, [])

    def test_interrupted_dictation_retries_in_its_original_position(self):
        self.app.recording = True
        self.app.rows = [('text', 'First')]
        with patch.object(self.app.wire, 'call', return_value=dict(kind='failed', value={'audioPath': '/tmp/clip.wav'})):
            self.app.dictate()
            drain()
        self.assertEqual(self.app.rows[1], ('recording', '/tmp/clip.wav'))
        self.app.rows.append(('text', 'Last'))
        self.app.send()
        self.assertNotIn('send_msg', [cmd for cmd, _ in self.app.wire.calls])
        with patch.object(self.app.wire, 'call', return_value=dict(kind='text', value='Middle')) as retry:
            self.app.retry(self.app.rows[1])
            drain()
            retry.assert_called_once_with('retry_transcription', {'path': '/tmp/clip.wav'})
        self.assertEqual([value for _, value in self.app.rows], ['First', 'Middle', 'Last'])

    def test_multi_select_keeps_both_selected_and_written_answers(self):
        ask = dict(sessionId='s1', payload=dict(type='questions_asked', requestId='r2', questions=[
            dict(question='Where?', multiSelect=True, freeText=True, options=[dict(label='Here')])]))
        self.app.event('live_state', dict(asks=[ask]))
        children = self.app.card.get_children()
        next(c for c in children if isinstance(c, island.Gtk.CheckButton)).set_active(True)
        next(c for c in children if isinstance(c, island.Gtk.Entry)).set_text('There')
        children[-1].clicked()
        drain()
        args = next(args for cmd, args in self.app.wire.calls if cmd == 'answer_questions')
        self.assertEqual(args['answers'], {'Where?': 'Here, There'})

    def test_shift_draw_splits_dictation_and_crops_to_strokes(self):
        self.app.toggle()
        self.app.dictate()
        drain()
        self.app.shift(True)
        drain()
        ink = self.app.ink
        ink.press(None, SimpleNamespace(button=1, x=10, y=15))
        ink.motion(None, SimpleNamespace(x=100, y=95))
        self.app.shift(False)
        self.app.dictate()
        drain()
        self.assertFalse(self.app.recording)
        self.assertEqual(self.app.rows[0], ('text', 'Before'))
        self.assertEqual(self.app.rows[2], ('text', 'Dictated words'))
        image = island.cairo.ImageSurface.create_from_png(self.app.rows[1][1])
        scale = self.app.get_scale_factor()
        self.assertEqual((image.get_width(), image.get_height()), (261 * scale, 256 * scale))
        self.assertTrue(any(image.get_data()))

    def test_close_while_starting_finishes_dictation_and_keeps_draft(self):
        self.app.toggle()
        self.app.dictate()
        self.app.dismiss()
        drain()
        self.assertFalse(self.app.get_visible())
        self.assertFalse(self.app.recording)
        self.assertEqual(self.app.rows, [('text', 'Dictated words')])

    def test_open_panel_always_takes_one_tap(self):
        self.app.tap(5, True)
        self.assertFalse(self.app.get_visible())
        self.app.tap(5.2, True)
        self.assertTrue(self.app.get_visible())
        self.app.tap(8, True)
        drain()
        self.assertTrue(self.app.recording)
        self.app.dismiss()
        drain()

    def test_cancel_removes_private_capture(self):
        path = island.capture_path()
        island.cairo.ImageSurface(island.cairo.FORMAT_ARGB32, 10, 10).write_to_png(str(path))
        window = island.Annotation(path, self.fail)
        window.destroy()
        self.assertFalse(path.exists())

    def test_failed_stop_releases_panel_and_preserves_input(self):
        self.app.toggle()
        self.app.recording = True
        with patch.object(self.app.wire, 'call', side_effect=RuntimeError('Interrupted')):
            self.app.dismiss()
            drain()
        self.assertFalse(self.app.recording)
        self.assertTrue(self.app.get_visible())

    def test_annotation_saves_pixels_and_undo(self):
        path = Path(self.tmp.name) / 'capture.png'
        surface = island.cairo.ImageSurface(island.cairo.FORMAT_ARGB32, 100, 100)
        surface.write_to_png(str(path))
        result = []
        window = island.Annotation(path, result.append)
        window.strokes = [[(10, 10), (80, 80)]]
        window.undo()
        self.assertEqual(window.strokes, [])
        window.strokes = [[(10, 10), (80, 80)]]
        window.save()
        saved = island.cairo.ImageSurface.create_from_png(str(path))
        self.assertTrue(any(saved.get_data()))
        self.assertEqual(result, [str(path)])


if __name__ == '__main__':
    unittest.main()
