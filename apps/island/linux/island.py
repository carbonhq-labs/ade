#!/usr/bin/env python3
"""Carbon Island for Linux. Requires PyGObject, GTK 3 and websocket-client."""
import argparse
import ctypes
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import queue
import shutil
import socket
import subprocess
import sys
import threading
import time
import uuid

import gi
gi.require_version('Gtk', '3.0')
gi.require_foreign('cairo')
from gi.repository import Gtk, Gdk, GdkPixbuf, GLib, Gio
import cairo
import websocket

HOME = Path(__file__).resolve().parent if Path(__file__).name == 'island-linux.py' else Path(
    os.environ.get('CARBON_HOME', str(Path.home() / '.carbon')))


def preferences():
    try:
        return json.loads((HOME / 'island-prefs.json').read_text())
    except (OSError, ValueError):
        return {}


class Wire:
    def __init__(self, event, status):
        self.event, self.status = event, status
        self.lock = threading.Lock()
        self.pending = {}
        self.next_id = 0
        self.ws = None
        threading.Thread(target=self.run, daemon=True).start()

    def run(self):
        while True:
            ws = None
            try:
                port = int((HOME / 'serve-port').read_text().splitlines()[0])
                token = (HOME / 'serve-token').read_text().strip()
                ws = websocket.create_connection(f'ws://127.0.0.1:{port}', timeout=10,
                                                 http_no_proxy=['127.0.0.1'])
                ws.send(json.dumps(dict(v=1, token=token, client='island')))
                welcome = json.loads(ws.recv())
                if 'err' in welcome:
                    raise RuntimeError(str(welcome['err']))
                ws.settimeout(None)
                with self.lock:
                    self.ws = ws
                GLib.idle_add(self.status, 'Connected')
                while True:
                    frame = json.loads(ws.recv())
                    if 'id' in frame:
                        with self.lock:
                            waiter = self.pending.pop(frame['id'], None)
                        if waiter:
                            waiter.put(frame)
                    elif 'event' in frame:
                        GLib.idle_add(self.event, frame['event'], frame.get('payload', {}))
            except Exception as error:
                GLib.idle_add(self.status, f'Waiting for Carbon: {error}')
            finally:
                with self.lock:
                    self.ws = None
                    waiting, self.pending = self.pending, {}
                for waiter in waiting.values():
                    waiter.put({'err': 'Connection lost; check before retrying a send.'})
                if ws:
                    ws.close()
            time.sleep(2)

    def call(self, cmd, args=None):
        waiter = queue.Queue()
        with self.lock:
            if not self.ws:
                raise RuntimeError('Open Carbon and wait for its server.')
            self.next_id += 1
            call_id = self.next_id
            self.pending[call_id] = waiter
            try:
                self.ws.send(json.dumps(dict(id=call_id, cmd=cmd, args=args or {})))
            except Exception:
                self.pending.pop(call_id, None)
                raise
        try:
            reply = waiter.get(timeout=.5 if cmd == 'selected_session' else 180)
        except queue.Empty:
            with self.lock:
                self.pending.pop(call_id, None)
            raise RuntimeError('Carbon took too long to reply. Check before retrying.')
        if 'err' in reply:
            raise RuntimeError(str(reply['err']))
        return reply.get('ok')


class Annotation(Gtk.Window):
    def __init__(self, path, done):
        super().__init__(title='Annotate capture')
        self.path, self.done = path, done
        self.saved = False
        self.connect('destroy', lambda *_: None if self.saved else self.path.unlink(missing_ok=True))
        self.image = GdkPixbuf.Pixbuf.new_from_file(str(path))
        self.strokes, self.current = [], []
        self.set_default_size(min(self.image.get_width(), 1000), min(self.image.get_height(), 750))
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        self.add(box)
        bar = Gtk.Box(spacing=8)
        box.pack_start(bar, False, False, 0)
        for label, fn in [('Undo', self.undo), ('Cancel', lambda *_: self.destroy()), ('Add capture', self.save)]:
            button = Gtk.Button(label=label)
            button.connect('clicked', fn)
            bar.pack_start(button, False, False, 0)
        self.area = Gtk.DrawingArea()
        self.area.set_size_request(300, 240)
        self.area.add_events(Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.BUTTON_RELEASE_MASK | Gdk.EventMask.POINTER_MOTION_MASK)
        self.area.connect('draw', self.draw)
        self.area.connect('button-press-event', self.press)
        self.area.connect('motion-notify-event', self.motion)
        self.area.connect('button-release-event', self.release)
        box.pack_start(self.area, True, True, 0)
        self.show_all()

    def scale(self):
        return min(self.area.get_allocated_width() / self.image.get_width(),
                   self.area.get_allocated_height() / self.image.get_height())

    def ink(self, cr):
        cr.set_source_rgb(1, .22, .2)
        cr.set_line_width(4)
        cr.set_line_cap(cairo.LINE_CAP_ROUND)
        cr.set_line_join(cairo.LINE_JOIN_ROUND)
        for stroke in self.strokes + [self.current]:
            if stroke:
                cr.move_to(*stroke[0])
                for point in stroke[1:]:
                    cr.line_to(*point)
                if len(stroke) == 1:
                    cr.line_to(stroke[0][0] + .1, stroke[0][1])
                cr.stroke()

    def draw(self, _, cr):
        cr.scale(self.scale(), self.scale())
        Gdk.cairo_set_source_pixbuf(cr, self.image, 0, 0)
        cr.paint()
        self.ink(cr)

    def press(self, _, e):
        if e.button == 1:
            self.current = [(e.x / self.scale(), e.y / self.scale())]

    def motion(self, _, e):
        if self.current:
            self.current.append((e.x / self.scale(), e.y / self.scale()))
            self.area.queue_draw()

    def release(self, *_):
        if self.current:
            self.strokes.append(self.current)
            self.current = []
            self.area.queue_draw()

    def undo(self, *_):
        if self.strokes:
            self.strokes.pop()
            self.area.queue_draw()

    def save(self, *_):
        surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, self.image.get_width(), self.image.get_height())
        cr = cairo.Context(surface)
        Gdk.cairo_set_source_pixbuf(cr, self.image, 0, 0)
        cr.paint()
        self.ink(cr)
        surface.write_to_png(str(self.path))
        self.saved = True
        self.done(str(self.path))
        self.destroy()


def capture_path():
    folder = HOME / 'attachments' / 'island'
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    return folder / f'{uuid.uuid4()}.png'


class LiveInk(Gtk.Window):
    """Only intercept the pointer while Shift is down during dictation."""
    def __init__(self, owner):
        super().__init__(type=Gtk.WindowType.POPUP)
        self.owner = owner
        self.strokes, self.current = [], []
        self.timeout = 0
        self.background = None
        self.set_accept_focus(False)
        self.set_app_paintable(True)
        screen = self.get_screen()
        if screen.is_composited() and screen.get_rgba_visual():
            self.set_visual(screen.get_rgba_visual())
        self.add_events(Gdk.EventMask.BUTTON_PRESS_MASK | Gdk.EventMask.BUTTON_RELEASE_MASK |
                        Gdk.EventMask.POINTER_MOTION_MASK)
        self.connect('draw', self.draw)
        self.connect('button-press-event', self.press)
        self.connect('motion-notify-event', self.motion)
        self.connect('button-release-event', self.release)

    def arm(self):
        if not self.strokes:
            display = self.get_display()
            _, x, y = display.get_default_seat().get_pointer().get_position()
            self.bounds = b = display.get_monitor_at_point(x, y).get_geometry()
            self.move(b.x, b.y)
            self.resize(b.width, b.height)
            if not self.get_screen().is_composited():
                self.background = Gdk.pixbuf_get_from_window(Gdk.get_default_root_window(), b.x, b.y, b.width, b.height)
                if self.background is None:
                    return
        self.show()
        self.get_window().set_pass_through(False)
        self.get_window().set_cursor(Gdk.Cursor.new_from_name(self.get_display(), 'crosshair'))

    def disarm(self):
        self.release()
        if self.strokes:
            self.get_window().set_pass_through(True)
        else:
            self.hide()
            self.background = None

    def draw(self, _, cr):
        cr.set_operator(cairo.OPERATOR_SOURCE)
        if self.background:
            Gdk.cairo_set_source_pixbuf(cr, self.background, 0, 0)
        else:
            cr.set_source_rgba(0, 0, 0, 0)
        cr.paint()
        cr.set_operator(cairo.OPERATOR_OVER)
        Annotation.ink(self, cr)

    def press(self, _, event):
        if event.button != 1 or self.current:
            return
        if self.timeout:
            GLib.source_remove(self.timeout)
            self.timeout = 0
        if not self.strokes:
            self.owner.begin_ink()
        self.current = [(event.x, event.y)]
        self.queue_draw()

    def motion(self, _, event):
        if self.current:
            self.current.append((event.x, event.y))
            self.queue_draw()

    def release(self, *_):
        if self.current:
            self.strokes.append(self.current)
            self.current = []
            self.timeout = GLib.timeout_add(1500, self.commit)

    def commit(self):
        self.release()
        if self.timeout:
            GLib.source_remove(self.timeout)
            self.timeout = 0
        self.hide()
        self.background = None
        if not self.strokes:
            return
        self.get_display().sync()
        b = self.bounds
        xs, ys = zip(*(point for stroke in self.strokes for point in stroke))
        x, y = max(0, int(min(xs)) - 160), max(0, int(min(ys)) - 160)
        w = min(b.width, int(max(xs)) + 161) - x
        h = min(b.height, int(max(ys)) + 161) - y
        image = Gdk.pixbuf_get_from_window(Gdk.get_default_root_window(), b.x + x, b.y + y, w, h)
        try:
            if not image:
                raise RuntimeError('Screen capture unavailable.')
            surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, image.get_width(), image.get_height())
            cr = cairo.Context(surface)
            Gdk.cairo_set_source_pixbuf(cr, image, 0, 0)
            cr.paint()
            cr.scale(image.get_width() / w, image.get_height() / h)
            cr.translate(-x, -y)
            Annotation.ink(self, cr)
            path = capture_path()
            surface.write_to_png(str(path))
            self.owner.rows.append(('image', str(path)))
            self.owner.draw_rows()
        except (OSError, RuntimeError, cairo.Error) as error:
            self.owner.status(str(error))
        finally:
            self.strokes.clear()


class Portal:
    bus_name = 'org.freedesktop.portal.Desktop'
    path = '/org/freedesktop/portal/desktop'

    def __init__(self, owner):
        self.owner = owner
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION)
        self.session = None

    def request(self, interface, method, signature, args, options, done, failed):
        token = 'carbon' + uuid.uuid4().hex
        sender = self.bus.get_unique_name()[1:].replace('.', '_')
        path = f'{self.path}/request/{sender}/{token}'
        options['handle_token'] = GLib.Variant('s', token)
        def response(bus, sender, path, interface, signal, params):
            bus.signal_unsubscribe(subscription)
            code, result = params.unpack()
            if code:
                failed('Request cancelled.' if code == 1 else 'Desktop request failed.')
            else:
                done(result)
        def sent(bus, result):
            try:
                bus.call_finish(result)
            except GLib.Error as error:
                bus.signal_unsubscribe(subscription)
                failed(error.message)
        subscription = self.bus.signal_subscribe(self.bus_name, 'org.freedesktop.portal.Request',
                                                 'Response', path, None, Gio.DBusSignalFlags.NONE, response)
        self.bus.call(self.bus_name, self.path, 'org.freedesktop.portal.' + interface, method,
                      GLib.Variant(signature, (*args, options)), GLib.VariantType.new('(o)'),
                      Gio.DBusCallFlags.NONE, 10000, None, sent)

    def shortcuts(self):
        def activated(bus, sender, path, interface, signal, params):
            session, key, *_ = params.unpack()
            if self.session == session:
                if key == 'toggle':
                    self.owner.toggle()
                elif key == 'capture':
                    self.owner.capture()
        def failed(message):
            self.owner.status('Bind Island commands in desktop shortcuts. ' + message)
        def created(result):
            self.session = result['session_handle']
            self.bus.signal_subscribe(self.bus_name, 'org.freedesktop.portal.GlobalShortcuts',
                                      'Activated', self.path, None, Gio.DBusSignalFlags.NONE, activated)
            shortcuts = [(key, {'description': GLib.Variant('s', label),
                                'preferred_trigger': GLib.Variant('s', trigger)})
                         for key, label, trigger in [('toggle', 'Open Carbon Island or dictate', 'CTRL+ALT+space'),
                                                     ('capture', 'Capture for Carbon Island', 'LOGO+SHIFT+2')]]
            self.request('GlobalShortcuts', 'BindShortcuts', '(oa(sa{sv})sa{sv})',
                         (self.session, shortcuts, ''), {}, lambda _: None, failed)
        self.request('GlobalShortcuts', 'CreateSession', '(a{sv})', (),
                     {'session_handle_token': GLib.Variant('s', 'carbon' + uuid.uuid4().hex)}, created, failed)

    def capture(self, captured, failed):
        def selected(result):
            try:
                src, host = GLib.filename_from_uri(result['uri'])
                if host not in (None, '', 'localhost') or not Path(src).is_file():
                    raise ValueError('No local capture returned.')
                path = capture_path()
                shutil.copyfile(src, path)
                captured(path)
            except (OSError, KeyError, ValueError, GLib.Error) as error:
                failed(str(error))
        self.request('Screenshot', 'Screenshot', '(sa{sv})', ('',),
                     {'interactive': GLib.Variant('b', True)}, selected, failed)


class Island(Gtk.Window):
    def __init__(self):
        super().__init__(title='Carbon Island')
        self.sessions, self.projects, self.asks, self.rows = [], [], [], []
        self.recording = self.starting = self.busy = self.capturing = False
        self.stop_pending = self.closing = self.quitting = False
        self.ink = self.portal = None
        self.last_tap = 0
        self.visit = 0
        self.model_options = {}
        self.meter_stop = threading.Event()
        self.set_focus_on_map(False)
        self.set_keep_above(True)
        self.set_skip_taskbar_hint(True)
        self.set_default_size(520, 460)
        self.set_border_width(12)
        self.connect('delete-event', self.dismiss)
        self.connect('key-press-event', self.key)
        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        self.add(box)
        self.status_label = Gtk.Label(label='Connecting to Carbon…', xalign=0)
        box.pack_start(self.status_label, False, False, 0)
        self.sessions_pick = Gtk.ComboBoxText()
        self.selection_handler = self.sessions_pick.connect('changed', self.selected)
        box.pack_start(self.sessions_pick, False, False, 0)
        self.projects_pick = Gtk.ComboBoxText()
        self.new_controls = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        box.pack_start(self.new_controls, False, False, 0)
        self.new_controls.pack_start(self.projects_pick, False, False, 0)
        self.agents = Gtk.ComboBoxText()
        self.models = Gtk.ComboBoxText()
        self.agents.connect('changed', self.load_models)
        choices = Gtk.Box(spacing=6)
        self.new_controls.pack_start(choices, False, False, 0)
        for choice in (self.agents, self.models):
            choices.pack_start(choice, True, True, 0)
        options = Gtk.Box(spacing=6)
        self.new_controls.pack_start(options, False, False, 0)
        self.efforts = Gtk.ComboBoxText()
        self.stance = Gtk.ComboBoxText()
        self.fast = Gtk.CheckButton(label='Fast')
        self.worktree = Gtk.CheckButton(label='Worktree', active=True)
        for option in (self.efforts, self.stance, self.fast, self.worktree):
            options.pack_start(option, True, True, 0)
        self.models.connect('changed', self.model_changed)
        self.card = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=6)
        box.pack_start(self.card, False, False, 0)
        self.transcript = Gtk.Label(xalign=0, selectable=True, wrap=True)
        self.history = scroll = Gtk.ScrolledWindow()
        scroll.set_min_content_height(90)
        scroll.add(self.transcript)
        box.pack_start(scroll, True, True, 0)
        self.meter = Gtk.LevelBar()
        self.meter.set_no_show_all(True)
        box.pack_start(self.meter, False, False, 0)
        self.draft = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
        box.pack_start(self.draft, False, False, 0)
        self.entry = Gtk.TextView(wrap_mode=Gtk.WrapMode.WORD_CHAR)
        self.entry.connect('key-press-event', self.key)
        self.entry.set_size_request(-1, 80)
        box.pack_start(self.entry, False, False, 0)
        bar = Gtk.Box(spacing=6)
        box.pack_start(bar, False, False, 0)
        self.mic = self.button(bar, 'Dictate', self.dictate)
        self.button(bar, 'Capture', self.capture)
        self.button(bar, 'Add row', self.add_text)
        self.button(bar, 'Save draft', lambda *_: self.send(draft=True))
        self.send_button = self.button(bar, 'Send', self.send)
        self.button(bar, 'Open in Carbon', self.open_session)
        self.drag_dest_set(Gtk.DestDefaults.ALL, [], Gdk.DragAction.COPY)
        self.drag_dest_add_uri_targets()
        self.connect('drag-data-received', self.files_dropped)
        self.wire = Wire(self.event, self.status)
        self.show_all()
        self.hide()
        self.model_changed()
        threading.Thread(target=self.control, daemon=True).start()
        if not os.environ.get('WAYLAND_DISPLAY'):
            threading.Thread(target=self.keyboard, daemon=True).start()
        else:
            try:
                self.portal = Portal(self)
                self.portal.shortcuts()
            except GLib.Error as error:
                self.status(error.message)
        GLib.timeout_add_seconds(4, self.refresh)
        GLib.timeout_add_seconds(2, self.finished)

    def files_dropped(self, _, context, x, y, selection, info, timestamp):
        if self.busy:
            return
        self.add_text()
        for uri in selection.get_uris():
            try:
                path, host = GLib.filename_from_uri(uri)
            except GLib.Error:
                continue
            if host in (None, '', 'localhost') and Path(path).is_file():
                self.rows.append(('image' if Path(path).suffix.lower() in ('.png', '.jpeg', '.jpg', '.webp') else 'file', path))
        self.draw_rows()

    def open_session(self, *_):
        sid = self.sessions_pick.get_active_id()
        if not sid or sid == 'new':
            return self.status('Choose an existing session first.')
        if self.recording or self.starting:
            return self.status('Stop dictation before switching windows.')
        self.work(lambda: self.wire.call('show_session', {'sessionId': sid}), lambda _: self.hide())

    def button(self, box, label, fn):
        b = Gtk.Button(label=label)
        b.connect('clicked', fn)
        box.pack_start(b, False, False, 0)
        return b

    def status(self, text):
        self.status_label.set_text(text)
        if text == 'Connected':
            self.refresh()
        return False

    def work(self, job, done=lambda _: None):
        def run():
            try:
                result = job()
                GLib.idle_add(done, result)
            except Exception as error:
                GLib.idle_add(self.status, str(error))
        threading.Thread(target=run, daemon=True).start()

    def finished(self):
        folder = HOME / 'island-done'
        if folder.is_dir():
            for path in folder.iterdir():
                self.status('Session finished. Choose it in the session list.')
                self.notify('A Carbon session finished.')
                path.unlink(missing_ok=True)
        return True

    def notify(self, message):
        if shutil.which('notify-send'):
            sound = ['-h', 'boolean:suppress-sound:true'] if preferences().get('island.notificationSound') == 'off' else []
            subprocess.Popen(['notify-send', *sound, 'Carbon Island', message], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def tap(self, now, double):
        if self.get_visible() or not double or now - self.last_tap < .4:
            self.last_tap = 0
            self.toggle()
        else:
            self.last_tap = now

    def dismiss(self, *_):
        if self.recording or self.starting:
            self.closing = True
            if self.recording and not self.busy:
                self.dictate()
        else:
            self.hide()
        return True

    def quit(self):
        self.quitting = True
        if self.starting:
            return
        if self.recording:
            self.recording = False
            if self.ink:
                self.ink.destroy()
                self.ink = None
            def cancel():
                try:
                    self.wire.call('cancel_transcription')
                finally:
                    GLib.idle_add(Gtk.main_quit)
            threading.Thread(target=cancel, daemon=True).start()
        else:
            Gtk.main_quit()

    def reload_when_idle(self):
        if self.recording or self.busy or self.get_visible() or self.rows or self.text():
            return True
        os.execl(sys.executable, sys.executable, str(Path(__file__).resolve()))

    def shift(self, down):
        if not self.recording or self.capturing:
            return
        if down and (not self.busy or self.ink and self.ink.strokes):
            if not self.ink:
                self.ink = LiveInk(self)
            self.ink.arm()
        elif self.ink:
            self.ink.disarm()

    def begin_ink(self):
        self.add_text()
        offset = len(self.rows)
        def ready(outcome, error):
            if error:
                self.status(error)
            elif outcome and outcome.get('kind') == 'text':
                self.rows.insert(offset, ('text', outcome['value']))
                self.draw_rows()
            if self.stop_pending or self.closing:
                self.stop_pending = False
                if self.recording:
                    self.dictate()
        self.cut(ready)

    def cut(self, callback):
        self.busy = True
        def ready(outcome, error=None):
            self.busy = False
            callback(outcome, error)
        def run():
            try:
                GLib.idle_add(ready, self.wire.call('cut_transcription'))
            except Exception as error:
                GLib.idle_add(ready, None, str(error))
        threading.Thread(target=run, daemon=True).start()

    def toggle(self):
        if self.capturing:
            return False
        if self.get_visible():
            self.dictate()
        else:
            self.visit += 1
            visit = self.visit
            previous = self.sessions_pick.get_active_id()
            def adopt(selected):
                if visit != self.visit or not self.get_visible():
                    return
                if (selected and previous == self.sessions_pick.get_active_id()
                        and not self.rows and not self.text() and not self.recording):
                    self.sessions_pick.set_active_id(selected)
                self.present()
                self.entry.grab_focus()
            def selection():
                try:
                    return self.wire.call('selected_session')
                except Exception:
                    return None
            self.work(selection, adopt)
            self.work(lambda: self.wire.call('island_opened'))
            self.show()
            self.new_controls.set_visible(self.sessions_pick.get_active_id() == 'new')
            prefs = preferences()
            self.history.set_visible(prefs.get('island.transcript') != 'hidden')
            compact = prefs.get('island.mode') == 'compact'
            self.entry.set_size_request(-1, 44 if compact else 80)
            self.resize(520, 260 if compact else 460)
            monitor = self.get_display().get_primary_monitor() or self.get_display().get_monitor(0)
            if monitor:
                bounds = monitor.get_workarea()
                width, height = self.get_size()
                self.move(bounds.x + (bounds.width - width) // 2,
                          bounds.y + bounds.height - height - 12 if prefs.get('island.placement') == 'bottom' else bounds.y + 12)
            self.refresh()
        return False

    def key(self, _, e):
        if e.state & Gdk.ModifierType.CONTROL_MASK and e.keyval == Gdk.KEY_s:
            self.send(draft=True)
            return True
        if e.keyval == Gdk.KEY_Escape:
            return self.dismiss()
        if e.keyval == Gdk.KEY_Return and not e.state & Gdk.ModifierType.SHIFT_MASK:
            if e.state & Gdk.ModifierType.CONTROL_MASK:
                self.add_text()
            else:
                self.send()
            return True
        return False

    def refresh(self):
        def fetched(data):
            sessions, projects = data
            active = self.sessions_pick.get_active_id()
            sessions = [s for s in sessions if not s.get('hidden') and not s.get('archived')]
            self.sessions, self.projects = sessions, projects
            self.sessions_pick.handler_block(self.selection_handler)
            self.sessions_pick.remove_all()
            self.sessions_pick.append('new', 'New session')
            for s in sessions:
                self.sessions_pick.append(s['sessionId'], f"{s.get('title') or 'Session'} · {s.get('status', 'idle')}")
            self.sessions_pick.set_active_id(active or (sessions[0]['sessionId'] if sessions else 'new'))
            if self.sessions_pick.get_active() < 0:
                self.sessions_pick.set_active_id('new')
            self.sessions_pick.handler_unblock(self.selection_handler)
            if active != self.sessions_pick.get_active_id():
                self.selected()
            project = self.projects_pick.get_active_id()
            self.projects_pick.remove_all()
            for p in projects:
                self.projects_pick.append(p['path'], p['name'])
            if project:
                self.projects_pick.set_active_id(project)
            if self.projects_pick.get_active() < 0:
                self.projects_pick.set_active(0)
            self.render_card()
        self.work(lambda: (self.wire.call('list_session_index_items', {'archived': False}),
                           self.wire.call('list_projects')), fetched)
        return True

    def model_changed(self, *_):
        model = self.model_options.get(self.models.get_active_id(), {})
        self.efforts.remove_all()
        levels = model.get('efforts', [])
        for level in levels:
            self.efforts.append(level, level.capitalize())
        self.efforts.set_visible(bool(levels))
        if levels:
            default = model.get('defaultEffort')
            self.efforts.set_active_id(default if default in levels else levels[0])
        self.fast.set_active(False)
        self.fast.set_visible(bool(model.get('supportsFast')) or self.agents.get_active_id() == 'fx')

    def load_models(self, *_):
        self.models.remove_all()
        harness = self.agents.get_active_id()
        if not harness:
            return

        modes = {'manual': 'Ask every time', 'auto': 'Auto', 'plan': 'Plan',
                 'bypassPermissions': 'Bypass permissions'}
        if harness != 'claude_code':
            modes.pop('plan')
        if harness == 'fx':
            modes.pop('bypassPermissions')
        self.stance.remove_all()
        for value, label in modes.items():
            self.stance.append(value, label)
        self.stance.set_active_id('manual')
        self.stance.set_visible(harness != 'pi' and not harness.startswith('acp:'))

        def loaded(models):
            if harness != self.agents.get_active_id():
                return
            self.model_options = {model['id']: model for model in models}
            for model in models:
                self.models.append(model['id'], model['label'])
            self.models.set_active(0)
            if not models:
                self.status('Configure a model in Carbon first.')
        self.work(lambda: self.wire.call('list_models', {'harness': harness}), loaded)

    def load_agents(self):
        def loaded(agents):
            if self.agents.get_active_id():
                return
            self.agents.remove_all()
            for agent in agents:
                if agent['available']:
                    self.agents.append(agent['harness'], agent['label'])
            self.agents.set_active(0)
            if not self.agents.get_active_id():
                self.status('Configure an agent in Carbon first.')
        self.work(lambda: self.wire.call('agent_availability'), loaded)

    def selected(self, *_):
        sid = self.sessions_pick.get_active_id()
        self.new_controls.set_visible(sid == 'new')
        if sid == 'new' and not self.agents.get_active_id():
            self.load_agents()
        self.render_card()
        if sid and sid != 'new':
            def loaded(s):
                if self.sessions_pick.get_active_id() != sid:
                    return
                messages = [e.get('payload', {}).get('text', '') for e in (s or {}).get('events', [])
                            if e.get('payload', {}).get('type') in ('assistant_text',)]
                self.transcript.set_text('\n\n'.join(messages[-3:])[-6000:])
            self.work(lambda: self.wire.call('get_session_by_id', {'sessionId': sid, 'turns': 3}), loaded)
        else:
            self.transcript.set_text('Choose a project to start a session.')

    def event(self, name, payload):
        if name == 'live_state':
            self.asks = payload.get('asks', [])
        elif name == 'agent_event':
            p = payload.get('payload', {})
            kind = p.get('type')
            if kind in ('permission_requested', 'questions_asked'):
                self.asks.append(payload)
                self.notify('A session needs your answer. Open Carbon Island with its activation shortcut.')
            elif kind == 'permission_decided':
                self.asks = [a for a in self.asks if not (a['sessionId'] == payload['sessionId'] and
                             a['payload']['requestId'] == p['requestId'])]
            elif kind == 'turn_completed':
                self.asks = [a for a in self.asks if a['sessionId'] != payload['sessionId'] or a['payload'].get('replyAsMessage')]
            if payload.get('sessionId') == self.sessions_pick.get_active_id() and kind == 'assistant_text':
                self.transcript.set_text(p.get('text', '')[-6000:])
        self.render_card()
        return False

    def render_card(self):
        signature = json.dumps([self.sessions_pick.get_active_id(), self.asks], sort_keys=True)
        if getattr(self, 'card_signature', None) == signature:
            return
        self.card_signature = signature
        for child in self.card.get_children():
            child.destroy()
        sid = self.sessions_pick.get_active_id()
        matching = [a for a in self.asks if a['sessionId'] == sid]
        if self.asks:
            label = Gtk.Label(label=f'{len(self.asks)} requests need attention', xalign=0)
            self.card.pack_start(label, False, False, 0)
            if not matching:
                self.button(self.card, 'Go to request', lambda *_: self.sessions_pick.set_active_id(self.asks[0]['sessionId']))
        if matching:
            ask = matching[0]['payload']
            args = dict(sessionId=sid, requestId=ask['requestId'])
            if ask['type'] == 'permission_requested':
                label = Gtk.Label(label=ask.get('title') or ask.get('description') or ask.get('toolName'), wrap=True)
                self.card.pack_start(label, False, False, 0)
                for option in ask.get('options', []):
                    self.button(self.card, option.get('label', option['id']),
                                lambda _, oid=option['id']: self.reply('respond_permission', dict(args, optionId=oid)))
            else:
                answers = []
                for q in ask.get('questions', []):
                    self.card.pack_start(Gtk.Label(label=q['question'], wrap=True, xalign=0), False, False, 0)
                    picks = []
                    for option in q.get('options', []):
                        b = Gtk.CheckButton(label=option['label'])
                        self.card.pack_start(b, False, False, 0)
                        picks.append((b, option['label']))
                        if not q.get('multiSelect'):
                            b.connect('toggled', self.exclusive, picks)
                    entry = Gtk.Entry()
                    entry.set_placeholder_text('Your answer')
                    if q.get('freeText', True):
                        self.card.pack_start(entry, False, False, 0)
                    answers.append((q['question'], picks, entry, q.get('multiSelect')))
                def submit(*_):
                    values = {}
                    for q, picks, entry, multi in answers:
                        selected = [label for b, label in picks if b.get_active()]
                        other = entry.get_text().strip()
                        if other:
                            selected = selected + [other] if multi else [other]
                        values[q] = ', '.join(selected)
                    if all(values.values()):
                        self.reply('answer_questions', dict(args, answers=values))
                self.button(self.card, 'Answer', submit)
        self.card.show_all()

    def exclusive(self, button, picks):
        if button.get_active():
            for other, _ in picks:
                if other != button:
                    other.set_active(False)

    def reply(self, cmd, args):
        def answered(_):
            self.asks = [a for a in self.asks if not (a['sessionId'] == args['sessionId'] and a['payload']['requestId'] == args['requestId'])]
            self.render_card()
        self.work(lambda: self.wire.call(cmd, args), answered)

    def text(self):
        b = self.entry.get_buffer()
        return b.get_text(b.get_start_iter(), b.get_end_iter(), True).strip()

    def add_text(self, *_):
        text = self.text()
        if text:
            self.rows.append(('text', text))
            self.entry.get_buffer().set_text('')
            self.draw_rows()

    def draw_rows(self):
        for c in self.draft.get_children():
            c.destroy()
        for i, (kind, value) in enumerate(self.rows):
            row = Gtk.Box(spacing=4)
            label = Gtk.Label(label=value[:70] if kind == 'text' else Path(value).name, xalign=0)
            row.pack_start(label, True, True, 0)
            if kind == 'recording':
                label.set_text('Dictation interrupted')
                self.button(row, 'Retry', lambda _, r=(kind, value): self.retry(r))
            self.button(row, '↑', lambda _, n=i: self.move_row(n))
            self.button(row, 'Remove', lambda _, n=i: self.remove_row(n))
            self.draft.pack_start(row, False, False, 0)
        self.draft.show_all()

    def retry(self, row):
        if self.busy or self.recording:
            return
        self.busy = True
        def ready(result, error=None):
            self.busy = False
            if row not in self.rows:
                return
            if result and result.get('kind') == 'text':
                self.rows[self.rows.index(row)] = ('text', result['value'])
                self.draw_rows()
            else:
                self.status(error or 'Could not transcribe. Check the model in Carbon settings.')
        def run():
            try:
                result = self.wire.call('retry_transcription', {'path': row[1]})
                GLib.idle_add(ready, result)
            except Exception as error:
                GLib.idle_add(ready, None, str(error))
        threading.Thread(target=run, daemon=True).start()

    def move_row(self, i):
        if i:
            self.rows[i-1], self.rows[i] = self.rows[i], self.rows[i-1]
            self.draw_rows()

    def remove_row(self, i):
        self.rows.pop(i)
        self.draw_rows()

    def send(self, *_, draft=False):
        if self.busy or self.recording:
            return self.status('Stop dictation before sending.')
        self.add_text()
        if not self.rows:
            return
        if any(kind == 'recording' for kind, _ in self.rows):
            return self.status('Retry or remove the interrupted recording first.')
        sid = self.sessions_pick.get_active_id()
        new = sid == 'new'
        item = next((s for s in self.sessions if s['sessionId'] == sid), {})
        cwd = self.projects_pick.get_active_id() if new else item.get('cwd')
        if not cwd:
            return self.status('Choose a project first.')
        if new:
            item = dict(harness=self.agents.get_active_id(), model=self.models.get_active_id(),
                        effort=self.efforts.get_active_id(), permissionMode=self.stance.get_active_id(),
                        fast=self.fast.get_active())
            if not item['harness'] or item['model'] is None:
                return self.status('Choose an agent and a model first.')
        elif not item:
            return self.status('Choose a session first.')
        files, parts = [], []
        images = 0
        for kind, value in self.rows:
            if kind == 'image':
                images += 1
                files.append(value)
                parts.append(f'[Image {images}]')
            elif kind == 'file':
                files.append(value)
                parts.append(f'[File: {Path(value).name}]')
            else:
                parts.append(value)
        args = dict(sessionId=str(uuid.uuid4()) if new else sid, prompt='\n\n'.join(parts),
                    attachmentPaths=files, isNewSession=new, cwd=cwd,
                    harness=item['harness'], model=item['model'],
                    effort=item.get('effort'), permissionMode=item.get('permissionMode', 'manual'),
                    fast=item.get('fast', False), useWorktree=new and self.worktree.get_active())
        if draft:
            if files:
                return self.status('Drafts hold text only. Remove attachments to save one.')
            args = dict(draft=dict(id=args['sessionId'] if new else str(uuid.uuid4()),
                                   created=datetime.now(timezone.utc).isoformat(timespec='milliseconds'),
                                   prompt=args['prompt'], projectPath=item.get('projectPath') or cwd,
                                   harness=args['harness'], model=args['model'], effort=args['effort'],
                                   permissionMode=args['permissionMode'], fast=args['fast'],
                                   useWorktree=args['useWorktree'] or bool(item.get('worktreeName') or
                                                                         item.get('worktreeRemoved'))))
        self.busy = True
        self.set_sensitive(False)
        def sent(ok, error=None):
            self.busy = False
            self.set_sensitive(True)
            if error:
                self.status(str(error))
            else:
                self.rows.clear()
                self.draw_rows()
                self.hide()
                self.refresh()
        def run():
            try:
                self.wire.call('create_draft' if draft else 'send_msg', args)
                GLib.idle_add(sent, True)
            except Exception as error:
                GLib.idle_add(sent, False, str(error))
        threading.Thread(target=run, daemon=True).start()

    def start_meter(self):
        stop = self.meter_stop = threading.Event()
        def measured(value):
            if not stop.is_set():
                self.meter.set_value(min(1, max(0, value or 0) ** .5))
        def read():
            while not stop.wait(.125):
                try:
                    value = self.wire.call('transcription_level')
                except Exception:
                    value = 0
                GLib.idle_add(measured, value)
        threading.Thread(target=read, daemon=True).start()

    def dictate(self, *_):
        if self.busy:
            if self.recording:
                self.stop_pending = True
            return
        stopping = self.recording
        self.starting = not stopping
        if self.ink:
            self.ink.commit()
            self.ink.destroy()
            self.ink = None
        if not stopping:
            self.add_text()
        self.busy = True
        self.mic.set_sensitive(False)
        def done(result, error=None):
            self.busy = False
            self.starting = False
            self.mic.set_sensitive(True)
            if stopping:
                self.recording = self.stop_pending = False
                self.meter_stop.set()
                self.meter.hide()
            if error:
                self.status(str(error))
            elif stopping:
                if result and result.get('kind') == 'text':
                    self.rows.append(('text', result.get('value', '')))
                    self.draw_rows()
                elif result and isinstance(result.get('value'), dict) and result['value'].get('audioPath'):
                    self.rows.append(('recording', result['value']['audioPath']))
                    self.draw_rows()
                    self.closing = False
                else:
                    self.status('No speech detected. Check the microphone in Carbon settings.')
            elif result:
                self.status(f'Dictation unavailable: {result}. Check Carbon transcription settings.')
            else:
                self.recording = True
                self.meter.show()
                self.start_meter()
            self.mic.set_label('Stop dictation' if self.recording else 'Dictate')
            if self.quitting:
                self.quit()
            elif self.closing:
                if self.recording:
                    self.dictate()
                else:
                    self.closing = False
                    if not error:
                        self.hide()
        def run():
            try:
                result = self.wire.call('stop_transcription' if stopping else 'start_transcription')
                GLib.idle_add(done, result)
            except Exception as error:
                GLib.idle_add(done, None, str(error))
        threading.Thread(target=run, daemon=True).start()

    def capture(self, *_):
        if self.busy or self.capturing:
            return
        self.add_text()
        if self.ink:
            self.ink.commit()
        if self.recording:
            def ready(outcome, error):
                if outcome and outcome.get('kind') == 'text':
                    self.rows.append(('text', outcome['value']))
                    self.draw_rows()
                if self.closing or self.stop_pending:
                    self.stop_pending = False
                    self.dictate()
                elif error:
                    self.status(error)
                else:
                    self.screenshot()
            self.cut(ready)
        else:
            self.screenshot()

    def screenshot(self):
        self.capturing = True
        self.hide()
        def restore(*_):
            self.capturing = False
            if not self.get_visible():
                self.toggle()
        def failed(message):
            restore()
            self.status(message)
        def captured(path):
            def added(value):
                self.rows.append(('image', value))
                self.draw_rows()
            try:
                annotation = Annotation(path, added)
                annotation.connect('destroy', restore)
            except GLib.Error as error:
                path.unlink(missing_ok=True)
                failed(str(error))
        def shoot():
            path = capture_path()
            try:
                if os.environ.get('WAYLAND_DISPLAY'):
                    if shutil.which('grim') and shutil.which('slurp'):
                        region = subprocess.check_output(['slurp'], text=True).strip()
                        subprocess.run(['grim', '-g', region, str(path)], check=True)
                    elif self.portal:
                        GLib.idle_add(self.portal.capture, captured, failed)
                        return
                    else:
                        raise RuntimeError('Install the desktop screenshot portal or grim and slurp.')
                elif shutil.which('gnome-screenshot'):
                    subprocess.run(['gnome-screenshot', '-a', '-f', str(path)], check=True)
                elif shutil.which('scrot'):
                    subprocess.run(['scrot', '-s', str(path)], check=True)
                else:
                    raise RuntimeError('Install gnome-screenshot or scrot.')
                if not path.is_file():
                    raise RuntimeError('Capture cancelled.')
                GLib.idle_add(captured, path)
            except Exception as error:
                path.unlink(missing_ok=True)
                GLib.idle_add(failed, str(error))
        GLib.timeout_add(250, lambda: threading.Thread(target=shoot, daemon=True).start())

    def control(self):
        path = str(HOME / 'island.sock')
        server = socket.socket(socket.AF_UNIX)
        try:
            server.bind(path)
            os.chmod(path, 0o600)
            server.listen(4)
            while True:
                conn, _ = server.accept()
                with conn:
                    conn.settimeout(2)
                    try:
                        command = conn.recv(100).decode().strip()
                        conn.sendall(b'ok')
                    except (OSError, UnicodeDecodeError):
                        continue
                if command == 'quit':
                    GLib.idle_add(self.quit)
                elif command == 'reload':
                    GLib.timeout_add_seconds(2, self.reload_when_idle)
                elif command == 'toggle':
                    GLib.idle_add(self.toggle)
                elif command == 'capture':
                    GLib.idle_add(self.capture)
        finally:
            server.close()
            Path(path).unlink(missing_ok=True)

    def keyboard(self):
        # XQueryKeymap observes physical state without grabbing keys from another app.
        try:
            x = ctypes.CDLL('libX11.so.6')
            x.XOpenDisplay.restype = ctypes.c_void_p
            x.XOpenDisplay.argtypes = [ctypes.c_char_p]
            x.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
            x.XQueryKeymap.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
            display = x.XOpenDisplay(None)
            if not display:
                return
            keys = {name: {x.XKeysymToKeycode(display, sym) for sym in syms}
                    for name, syms in {'control': [0xffe3, 0xffe4], 'option': [0xffe9, 0xffea],
                                       'command': [0xffeb, 0xffec]}.items()}
            x.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
            x.XDefaultRootWindow.restype = ctypes.c_ulong
            x.XQueryPointer.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_ulong), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_int), ctypes.POINTER(ctypes.c_uint)]
            root = x.XDefaultRootWindow(display)
            shift = {x.XKeysymToKeycode(display, sym) for sym in (0xffe1, 0xffe2)}
            previous, candidate, began = set(), False, 0
            reload_at = 0
            while True:
                state = ctypes.create_string_buffer(32)
                x.XQueryKeymap(display, state)
                down = {i for i in range(256) if state.raw[i // 8] & (1 << (i % 8))}
                if time.monotonic() >= reload_at:
                    prefs = preferences()
                    reload_at = time.monotonic() + 1
                chosen = keys.get(prefs.get('island.key', 'control'), set())
                now = time.monotonic()
                if bool(down and down <= shift) != bool(previous and previous <= shift):
                    GLib.idle_add(self.shift, bool(down and down <= shift))
                if down and not previous:
                    candidate, began = bool(down <= chosen), now
                windows = [ctypes.c_ulong(), ctypes.c_ulong()]
                coords = [ctypes.c_int() for _ in range(4)]
                mask = ctypes.c_uint()
                x.XQueryPointer(display, root, *(ctypes.byref(v) for v in windows + coords + [mask]))
                if down - chosen or mask.value & 0x1f00:
                    candidate = False
                if previous and not down:
                    if candidate and now - began < .6:
                        GLib.idle_add(self.tap, now, prefs.get('island.tap') == 'double')
                    candidate = False
                capture = prefs.get('island.captureKey', '19 768')
                if capture != 'none':
                    try:
                        code, modifiers = map(int, capture.split())
                        symbols = {18: '1', 19: '2', 20: '3', 21: '4', 23: '5', 22: '6', 26: '7', 28: '8', 25: '9', 29: '0', 49: ' '}
                        symbols.update(dict(zip([0,11,8,2,14,3,5,4,34,38,40,37,46,45,31,35,12,15,1,17,32,9,13,7,16,6], 'abcdefghijklmnopqrstuvwxyz')))
                        chord = {x.XKeysymToKeycode(display, ord(symbols[code]))}
                        for mask_bit, name in [(256, 'command'), (512, 'shift'), (2048, 'option'), (4096, 'control')]:
                            if modifiers & mask_bit:
                                held = {x.XKeysymToKeycode(display, 0xffe1), x.XKeysymToKeycode(display, 0xffe2)} if name == 'shift' else keys[name]
                                chord.add(next((k for k in held if k in down), -1))
                        if chord == down and chord != previous:
                            candidate = False
                            GLib.idle_add(self.capture)
                    except (ValueError, KeyError):
                        pass
                previous = down
                time.sleep(.012)
        except Exception as error:
            GLib.idle_add(self.status, f'Global key unavailable: {error}. Bind island.py --toggle in system shortcuts.')


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('--toggle', action='store_true')
    parser.add_argument('--capture', action='store_true')
    args = parser.parse_args()
    HOME.mkdir(parents=True, exist_ok=True)
    sock = socket.socket(socket.AF_UNIX)
    try:
        sock.connect(str(HOME / 'island.sock'))
        sock.sendall(b'capture' if args.capture else b'toggle' if args.toggle else b'ping')
        sock.recv(2)
        return
    except (ConnectionRefusedError, FileNotFoundError):
        (HOME / 'island.sock').unlink(missing_ok=True)
    finally:
        sock.close()
    island = Island()
    if args.toggle:
        island.toggle()
    if args.capture:
        island.capture()
    Gtk.main()


if __name__ == '__main__':
    main()
