"""Run with python3 tests/mobile.py and Playwright + Chromium. Only local test data."""
import datetime
import os
from pathlib import Path
import shutil
import threading
import unittest
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

APP = Path(__file__).resolve().parents[1]
KEY = 'jugan-kodi-v1'
TODAY = '2026-12-23'
FRIDAY = '2026-12-25'
EXAMPLE = '월~금 출근, 수요일 회식, 금요일 데이트, 주말은 집에서 쉬어'


class AppHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(APP), **kwargs)

    def do_GET(self):
        if not self.path.startswith('/jugan-kodi/'):
            return self.send_error(404)
        self.path = self.path[len('/jugan-kodi'):]
        super().do_GET()

    def log_message(self, *args):
        pass


def mock_external(route):
    req = route.request
    if req.resource_type == 'stylesheet':
        route.fulfill(content_type='text/css', body='')
    elif 'api.met.no' in req.url:
        route.fulfill(json={'properties': {'timeseries': []}})
    else:
        route.fulfill(json=[])


class Mobile(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server = ThreadingHTTPServer(('127.0.0.1', 0), AppHandler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cls.addClassCleanup(server.server_close)
        cls.addClassCleanup(server.shutdown)
        cls.url = f'http://127.0.0.1:{server.server_port}/jugan-kodi/'
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM') or shutil.which('chromium'))
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        self.errors = []
        self.ctx = self.browser.new_context(
            is_mobile=True, has_touch=True, viewport={'width': 390, 'height': 844},
            timezone_id='Asia/Seoul', locale='ko-KR',
            service_workers='allow' if self._testMethodName == 'test_offline' else 'block')
        self.addCleanup(self.ctx.close)
        self.ctx.route('https://**/*', mock_external)
        self.page = p = self.ctx.new_page()
        self.loc, self.ev = p.locator, p.evaluate
        p.set_default_timeout(3500)
        p.on('pageerror', lambda err: self.errors.append(str(err)))
        p.on('console', lambda msg: self.errors.append(msg.text) if msg.type == 'error' else None)
        p.clock.set_fixed_time(datetime.datetime.fromisoformat(TODAY + 'T08:00:00+09:00'))
        if self._testMethodName == 'test_offline':
            p.goto(self.url + 'icons/icon.svg')
            self.ev("Promise.all(['other-app-v1','jugan-kodi-v8'].map(k=>caches.open(k)))")
        p.goto(self.url)

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def capture(self, name):
        if os.getenv('CAPTURE'):
            path = APP / 'captures' / (name + '.png')
            path.parent.mkdir(exist_ok=True)
            self.page.screenshot(path=path)

    def tap(self, action, extra=''):
        self.loc(f'[data-action="{action}"]{extra}').first.tap()

    def tab(self, name):
        self.loc(f'nav [data-tab="{name}"]').tap()

    def data(self):
        return self.ev("key => JSON.parse(localStorage.getItem(key))", KEY)

    def start(self, indices=(0, 2, 3, 6, 7, 9, 14, 15, 17, 11, 12), text=EXAMPLE):
        self.loc('#onboard-text').fill(text)
        self.tap('onboard-next')
        for idx in indices:
            self.tap('add-basic', f'[data-idx="{idx}"]')
        self.tap('onboard-finish')

    def apply(self, text):
        self.loc('#day-text-form textarea').fill(text)
        self.loc('#day-text-form button').tap()

    def fits(self):
        self.assertTrue(self.ev('document.documentElement.scrollWidth <= innerWidth'),
                        self.ev('[innerWidth, document.documentElement.scrollWidth, ui.tab]'))

    def test_first_week_and_confirmation(self):
        self.assertEqual(self.loc('#onboard-text').get_attribute('placeholder'), EXAMPLE)
        self.capture('onboarding')
        self.loc('#onboard-text').fill(EXAMPLE)
        self.assertEqual(self.loc(f'[data-onboard-day="{FRIDAY}"]').input_value(), 'date')
        self.loc('[data-onboard-day="2026-12-21"]').select_option('interview')
        self.tap('onboard-next')
        self.assertTrue(self.loc('[data-action=onboard-finish]').is_disabled())
        self.capture('essentials')
        self.tap('onboard-back')
        self.assertEqual(self.loc('#onboard-text').input_value(), EXAMPLE)
        self.start()
        self.assertEqual(self.ev('scrollY'), 0)
        self.assertTrue(self.ev("$('.look').getBoundingClientRect().bottom <= $('.cta-bar').getBoundingClientRect().top"))
        self.assertEqual(self.loc('.look-label').inner_text(), 'AI 생성 데모 착장')
        before = self.data()
        self.assertEqual(before['days']['2026-12-21']['occasion'], 'interview')
        self.assertIn('hoesik', before['days'][TODAY]['parsed']['activities'])
        self.assertEqual(before['days']['2026-12-27']['occasion'], 'rest')
        self.assertIn('회식', self.loc('.day-jump').inner_text())
        self.assertNotIn('울 소재는 피하고', self.loc('.reason').inner_text())
        self.capture('week')
        self.tap('confirm-day')
        after = self.data()
        self.assertEqual(len(after['lookbook']), 1)
        self.assertTrue(after['plan'][TODAY]['confirmed'])
        self.assertEqual(after['plan'][FRIDAY], before['plan'][FRIDAY])
        self.assertEqual(after['plan']['2026-12-21'], before['plan']['2026-12-21'])
        self.assertEqual(self.loc('[data-action=swap-day]').count(), 0)
        self.page.reload()
        self.assertIn('확정됨', self.loc('.confirmed').inner_text())
        self.capture('confirmed-week')
        self.loc('#week-options summary').tap()
        self.loc('#week-text').fill('수요일 휴식, 금요일 면접')
        self.loc('#week-text-form button').tap()
        self.assertEqual(self.data()['plan'][TODAY], after['plan'][TODAY])
        self.assertEqual(self.data()['days'][FRIDAY]['occasion'], 'interview')
        self.tap('see-outfit')
        self.tap('sel-day', f'[data-date="{TODAY}"]')
        self.tap('undo-confirm')
        self.assertEqual(self.data()['lookbook'], [])
        self.assertFalse(any(i['wearCount'] for i in self.data()['items']))
        old = self.data()['plan'][TODAY]['itemIds']
        self.tap('swap-day')
        swapped = self.data()['plan'][TODAY]['itemIds']
        self.assertNotEqual(old, swapped)
        self.tap('swap-reason', '[data-v="fit"]')
        self.assertEqual(self.data()['plan'][TODAY]['itemIds'], swapped)
        self.tap('confirm-day')
        self.assertEqual(len(self.data()['lookbook']), 1)

    def test_week_overview_and_schedule_exceptions(self):
        text = '월~금 출근, 수요일 친구 모임, 목요일 휴식, 금요일 면접, 주말은 집에서 쉬어'
        self.loc('#onboard-text').fill(text)
        self.assertEqual(self.loc(f'[data-onboard-day="{TODAY}"]').input_value(), 'friends')
        self.assertEqual(self.loc('[data-onboard-day="2026-12-24"]').input_value(), 'rest')
        self.capture('schedule-preview')
        self.start(text=text)
        self.assertEqual(self.data()['days'][TODAY]['text'], '출근 친구 모임')
        self.assertEqual(self.data()['days'][TODAY]['occasion'], 'friends')
        self.assertFalse(self.data()['plan']['2026-12-24']['itemIds'])
        self.tap('confirm-day')
        self.assertIn('다른 날 코디 유지', self.loc('.confirmed').inner_text())
        self.tap('week-sheet')
        self.assertEqual(self.loc('.plan-row').count(), 7)
        self.assertEqual(self.loc('.plan-row .changed').count(), 0)
        self.assertEqual(self.loc('.plan-row .check').count(), 1)
        self.assertEqual(self.loc('.plan-row .laundry-mark').count(), 2)
        self.assertEqual(self.loc('.plan-row .pin').count(), 1)
        self.tap('open-day', f'[data-date="{FRIDAY}"]')
        self.assertEqual(self.loc('.day-cell.sel').get_attribute('data-date'), FRIDAY)
        self.tap('cal-mode', '[data-mode=month]')
        self.assertEqual(self.loc('.cal-cell').count(), 35)
        self.tap('week-sheet')
        self.tap('edit-week')
        self.assertTrue(self.ev("document.activeElement.id === 'week-text'"))
        self.loc('#week-text').fill('목요일 친구 모임, 평일 출근, 수요일 휴식')
        self.loc('#week-text-form button').tap()
        self.assertEqual(self.data()['days']['2026-12-24']['occasion'], 'friends')
        self.assertEqual(self.data()['days'][TODAY]['occasion'], 'friends')
        self.tap('see-outfit')
        self.tap('week-sheet')
        self.tap('open-day', '[data-date="2026-12-24"]')
        self.assertEqual(self.loc('.day-cell.sel').get_attribute('data-date'), '2026-12-24')
        self.assertEqual(self.ev("scrollY"), 0)
        self.page.set_viewport_size({'width': 320, 'height': 640})
        self.tap('week-sheet')
        self.fits()
        self.assertTrue(self.ev("$('.sheet').scrollHeight <= $('.sheet').clientHeight"))
        self.page.keyboard.press('Escape')
        self.assertFalse(self.loc('.sheet').count())

    def test_changed_outfits(self):
        # A normal Monday without special holiday reservations
        self.page.clock.set_fixed_time(datetime.datetime.fromisoformat('2026-12-07T08:00:00+09:00'))
        self.page.reload()
        self.start(indices=range(19), text='월~금 출근')
        before = self.data()['plan']
        self.tap('confirm-day')
        after = self.data()['plan']
        changed = sorted(d for d in after if set(after[d]['itemIds']) != set(before[d]['itemIds']))
        self.assertTrue(changed)
        self.assertIn(f'코디 {len(changed)}건 변경', self.loc('.confirmed').inner_text())
        self.tap('week-sheet', '.confirmed')
        self.assertEqual(self.loc('.plan-row:has(.changed)').evaluate_all('bs=>bs.map(b=>b.dataset.date)'), changed)
        self.page.wait_for_timeout(260)
        self.capture('week-overview')
        self.tap('open-day', '[data-date="2026-12-07"]')
        self.tap('undo-confirm')
        self.tap('week-sheet')
        self.assertFalse(self.loc('.replan-note').count())

    def test_closet_search_and_pictures(self):
        self.start(indices=range(19))
        self.assertEqual(self.loc('.look-items .garment').count(), 4)
        self.tab('closet')
        self.assertEqual(self.loc('#closet-results .garment').count(), 19)
        self.assertLess(self.loc('.card .thumb').first.bounding_box()['y'], 250)
        self.capture('wardrobe')
        self.loc('#closet-cat').select_option('shoes')
        self.assertEqual(self.loc('.card').count(), 4)
        self.ev("window.searchElement = $('#closet-search')")
        self.loc('#closet-search').fill('검은')
        self.assertTrue(self.ev("window.searchElement === document.activeElement"))
        self.assertEqual(self.loc('.card').count(), 2)
        self.loc('#closet-filter').select_option('laundry')
        self.assertEqual(self.loc('.card').count(), 0)
        self.tap('closet-reset')
        self.assertEqual(self.loc('.card').count(), 19)
        self.assertEqual(self.loc('#closet-search').input_value(), '')
        self.tap('item-sheet')
        self.assertEqual(self.loc('.item-preview .garment').count(), 1)
        self.tap('edit-item')
        self.loc('#edit-item-form [name=colorName]').fill('버건디')
        self.loc('#edit-item-form [type=submit]').tap()
        self.assertEqual(self.loc('.card .garment path').first.get_attribute('fill'), '#6b2332')
        self.tab('shop')
        self.loc('#shop-cat').select_option('shoes')
        self.loc('#shop-sort').select_option('low')
        cards = self.loc('.catalog-filters + .grid .card')
        self.assertTrue(all('신발' in t and '데모 상품' in t for t in cards.all_inner_texts()))
        prices = [int(p.split('원')[0].replace(',', '')) for p in cards.locator('.price').all_inner_texts()]
        self.assertGreater(len(prices), 1)
        self.assertEqual(prices, sorted(prices))
        self.tab('my')
        self.assertEqual(self.loc('.laundry-days button[aria-pressed=true]').all_inner_texts(), ['화', '토'])
        self.tap('laundry-day', '[data-d="1"]')
        self.assertIn(1, self.data()['settings']['laundryDays'])

    def test_tags_and_month(self):
        self.start()
        self.tap('edit-schedule')
        text = '여자친구랑 성수 카페 갔다가 한강 산책'
        self.apply(text)
        self.loc('.place-card').wait_for()
        self.capture('schedule')
        self.assertTrue(self.ev("$('.tags').getBoundingClientRect().bottom < $('.cta-bar').getBoundingClientRect().top"))
        self.assertTrue(all(h >= 44 for h in self.loc('.tag-chip button').evaluate_all('bs=>bs.map(b=>b.offsetHeight)')))
        self.tap('tag-edit', '[data-type=person]')
        self.loc('#tag-form input').fill('민서')
        self.loc('#tag-form button').tap()
        self.tap('tag-edit', '[data-type=place]')
        self.loc('#tag-form input').fill('서울숲')
        self.loc('#tag-form button').tap()
        self.loc('.place-card').get_by_text('서울숲').wait_for()
        for t in ['important', 'place', 'course', 'activity:cafe']:
            self.tap('tag-remove', f'[data-type="{t}"]')
        self.assertFalse(self.ev('dayInfo(ui.selDate).important'))
        self.assertEqual(self.loc('.place-card').count(), 0)
        self.tap('tag-edit', '[data-type=occasion]')
        self.tap('set-occasion', '[data-occ=friends]')
        self.apply(text)
        self.page.reload()
        day = self.data()['days'][TODAY]
        self.assertEqual(day['person'], '민서')
        self.assertEqual(day['occasion'], 'friends')
        self.assertEqual(day['parsed']['activities'], [])
        self.assertFalse(day['parsed']['placeInfo'])
        self.assertEqual(self.loc('.tags [data-type=occasion]').first.inner_text().split()[0], '친구')
        self.apply('출근')
        self.assertEqual(self.data()['days'][TODAY]['person'], '')
        self.tap('see-outfit')
        self.tap('cal-mode', '[data-mode=month]')
        self.tap('cal-nav', '[data-d="1"]')
        selected = self.loc('.cal-cell.sel').get_attribute('data-date')
        self.assertTrue(selected.startswith('2027-01'))
        self.tap('cal-day', '[data-date="2027-01-12"]')
        self.apply('민수랑 점심')
        self.tap('tag-remove', '[data-type=person]')
        self.tap('cal-mode', '[data-mode=week]')
        self.assertEqual(self.loc('.day-cell.sel').get_attribute('data-date'), '2027-01-12')
        self.assertEqual(self.data()['days']['2027-01-12']['person'], '')

    def test_repeat_limit_and_laundry(self):
        self.start(indices=(2, 6, 14), text='금요일 면접')
        plan = self.data()['plan']
        self.assertTrue(plan[FRIDAY]['itemIds'])
        self.assertFalse(plan[TODAY]['itemIds'])
        self.assertEqual(sum(bool(plan[f'2026-12-{i}']['itemIds']) for i in range(23, 27)), 2)
        self.tap('prioritize-day')
        self.assertTrue(self.data()['plan'][FRIDAY]['itemIds'])
        only = self.data()['plan'][TODAY]
        self.tap('swap-day')
        self.assertEqual(self.data()['plan'][TODAY], only)
        self.assertEqual(len(self.data()['taste']['log']), 0)
        self.tap('item-sheet')
        self.tap('to-laundry')
        self.assertFalse(any(p['itemIds'] for p in self.data()['plan'].values()))
        self.assertIn('세탁 중', self.loc('.outfit-empty').inner_text())
        self.tab('closet')
        self.tap('laundry-done')
        self.assertTrue(self.data()['plan'][TODAY]['itemIds'])
        self.tab('my')
        self.tap('repeat', '[data-n="1"]')
        self.assertEqual(sum(bool(self.data()['plan'][f'2026-12-{i}']['itemIds']) for i in range(23, 27)), 1)

    def test_registration_and_demo(self):
        self.tap('onboard-next')
        self.tap('onboard-register')
        image = str(APP / 'icons' / 'icon.svg')
        self.loc('#photo-input').set_input_files([image, image])
        self.loc('[data-photo-name]').first.fill('검은 니트')
        self.loc('[data-photo-name]').last.fill('청바지')
        self.assertEqual(self.loc('[data-photo-cat]').last.input_value(), 'bottom')
        self.loc('#photo-input').set_input_files([image])
        self.loc('[data-photo-name]').last.fill('운동화')
        self.loc('[data-photo-cat]').last.select_option('outer')
        self.loc('[data-photo-name]').last.fill('검은 운동화')
        self.assertEqual(self.loc('[data-photo-cat]').last.input_value(), 'outer')
        self.loc('[data-photo-cat]').last.select_option('shoes')
        self.capture('photo-registration')
        self.loc('#photo-save').tap()
        self.assertEqual(len(self.data()['items']), 3)
        self.assertTrue(all(i['image'].startswith('data:image/jpeg') for i in self.data()['items']))
        self.assertEqual(self.loc('#closet-results .thumb img').count(), 3)
        self.loc('#closet-search').fill('일치하지 않음')
        self.tab('register')
        self.assertTrue(self.loc('[data-idx="2"]').is_disabled())
        self.tap('add-basic', '[data-idx="1"]')
        self.tap('add-basic', '[data-idx="1"]')
        self.assertEqual(len(self.data()['items']), 3)
        self.tap('reg-tab', '[data-t=link]')
        self.loc('#capture-input').set_input_files(image)
        self.loc('#capture-preview').wait_for()
        self.loc('#product-name').fill('검은 슬랙스')
        self.tap('link-status', '[data-v=shipping]')
        self.loc('#link-form button[type=submit]').tap()
        item = self.data()['items'][-1]
        self.assertEqual(item['category'], 'bottom')
        self.assertEqual(item['availableFrom'], FRIDAY)
        self.assertTrue(item['image'].startswith('data:image/jpeg'))
        self.assertEqual(self.loc('.card .nm').first.inner_text(), '검은 슬랙스')
        for date, plan in self.data()['plan'].items():
            if date < FRIDAY:
                self.assertNotIn(item['id'], plan['itemIds'])
        self.tab('shop')
        self.assertGreater(self.loc('.card').count(), 0)
        self.assertTrue(all('데모 가격' in t and '데모 상품' in t for t in self.loc('.card').all_inner_texts()))
        self.assertIn('수수료', self.loc('main').inner_text())
        self.tap('buy')
        self.tap('buy-confirm')
        self.assertIn('데모 상품', self.loc('.card').first.inner_text())
        self.tab('calendar')
        self.tap('week-sheet')
        for row in self.loc('.plan-row:has([aria-label*="데모 상품"])').all():
            self.assertIn('데모 상품 포함', row.inner_text())
        self.loc('.sheet-close').tap()
        self.tab('my')
        self.tap('model', '[data-v=face]')
        self.tap('pick-model-photo')
        self.assertTrue(self.loc('[data-action=consent-agree]').is_visible())
        self.assertFalse(self.data()['settings']['modelConsent'])

    def test_existing_v1_and_layout(self):
        legacy = self.ev("""() => ({
            onboarded:true, items:BASIC_ITEMS.map((i,k)=>({...i,id:String(k),status:'owned',source:'owned'})),
            settings:{laundryDays:[2,6],repeatLimit:2,model:'ai',notifyMorning:false,custom:'v1'},
            plan:{'2026-12-21':{confirmed:true,itemIds:['1','7','14'],reason:'확정 기록'}},
            days:{'2026-12-21':{person:'지수',occasion:'interview'}},
            lookbook:[{date:'2026-12-21',itemIds:['1','7','14'],occasion:'interview'}],
            weather:{},generatedCache:{},extra:'keep'
        })""")
        self.ev("data => localStorage.setItem('jugan-kodi-v1', JSON.stringify(data))", legacy)
        self.page.reload()
        self.tap('confirm-day')
        self.assertEqual(self.data()['extra'], 'keep')
        self.assertEqual(self.data()['settings']['custom'], 'v1')
        self.assertEqual(self.data()['plan']['2026-12-21'], legacy['plan']['2026-12-21'])
        self.assertEqual(self.data()['items'][0]['name'], legacy['items'][0]['name'])
        self.assertEqual(len(self.data()['lookbook']), 2)
        self.tap('undo-confirm')
        self.assertEqual(self.data()['lookbook'], legacy['lookbook'])
        self.ev("""() => {
            const first = itemById(state.plan[ui.selDate].itemIds[0])
            first.name = '길게 입력한 옷 이름 '.repeat(6)
            first.demo = true
            render()
        }""")
        self.tap('week-sheet')
        self.assertIn('데모 상품 포함', self.loc('.plan-row[aria-pressed=true]').inner_text())
        self.loc('.sheet-close').tap()
        self.assertEqual(self.loc('nav button').evaluate_all('bs=>bs.map(b=>b.dataset.tab)'),
                         ['calendar', 'closet', 'register', 'shop', 'my'])
        for w, h in [(320, 640), (360, 740), (390, 844), (430, 932), (1280, 900)]:
            with self.subTest(width=w):
                self.page.set_viewport_size({'width': w, 'height': h})
                self.tab('calendar')
                self.assertTrue(self.ev("$('.look').getBoundingClientRect().bottom <= $('.cta-bar').getBoundingClientRect().top"))
                self.assertAlmostEqual(self.ev("$('.plus').getBoundingClientRect().left+$('.plus').offsetWidth/2"), w/2, delta=1)
                for view in ('comp', 'text', 'look'):
                    self.tap('view', f'[data-view={view}]')
                    self.fits()
                self.tap('cal-mode', '[data-mode=month]')
                self.fits()
                self.tap('cal-mode', '[data-mode=week]')
                for tab in ('closet', 'register', 'shop', 'my'):
                    self.tab(tab)
                    self.fits()
                    if tab == 'register':
                        for sub in ('link', 'photo'):
                            self.tap('reg-tab', f'[data-t={sub}]')
                            self.fits()

    def test_exclusions_and_cross_week(self):
        self.start()
        self.tap('item-sheet')
        self.tap('exclude-item')
        self.assertTrue(self.data()['weekExclusions'])
        excluded = self.data()['weekExclusions']['2026-12-21'][0]
        self.page.reload()
        self.assertTrue(all(excluded not in p['itemIds'] for p in self.data()['plan'].values()))
        self.tap('clear-exclusions')
        self.assertFalse(self.data()['weekExclusions'])
        self.tab('my')
        self.tap('repeat', '[data-n="1"]')
        self.tab('calendar')
        self.tap('sel-day', '[data-date="2026-12-27"]')
        self.apply('지민이랑 점심')
        self.tap('confirm-day')
        sunday = self.data()['plan']['2026-12-27']
        self.assertTrue(sunday['confirmed'])
        self.tap('week-nav', '[data-d="1"]')
        monday = self.data()['plan']['2026-12-28']
        self.assertTrue(monday['itemIds'])
        self.assertTrue(set(sunday['itemIds']).isdisjoint(monday['itemIds']))

    def test_late_result_does_not_restore_place(self):
        self.start()
        self.ev("() => { PlaceSearch.search = () => new Promise(resolve => window.answer = resolve); }")
        self.apply('친구랑 성수 카페')
        self.tap('tag-remove', '[data-type=place]')
        self.loc('#day-text-form textarea').fill('입력 중인 일정')
        self.ev("window.answer({name:'성수 카페',kind:'indoor'})")
        self.assertEqual(self.loc('.place-card').count(), 0)
        self.assertFalse(self.data()['days'][TODAY]['parsed']['placeQuery'])
        self.assertEqual(self.loc('#day-text-form textarea').input_value(), '입력 중인 일정')

    def test_confirmation_storage_failure(self):
        self.start()
        for action in ('confirm-day', 'undo-confirm'):
            before = self.data()
            self.ev("""() => {
                window.write = Storage.prototype.setItem
                Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError') }
            }""")
            self.tap(action)
            self.assertIn('저장 실패', self.loc('.toast').inner_text())
            self.assertEqual(self.ev("JSON.parse(JSON.stringify(state))"), before)
            self.assertEqual(self.data(), before)
            self.ev("() => { Storage.prototype.setItem = window.write }")
            self.tap(action)
        self.assertEqual(self.data()['lookbook'], [])

    def test_registration_storage_failure(self):
        self.tap('onboard-next')
        self.tap('onboard-register')
        self.loc('#photo-input').set_input_files(str(APP / 'icons' / 'icon.svg'))
        self.loc('[data-photo-name]').fill('검은 셔츠')
        self.ev("""() => {
            window.write = Storage.prototype.setItem
            Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError') }
        }""")
        self.loc('#photo-save').tap()
        self.assertIn('저장 실패', self.loc('.toast').inner_text())
        self.assertEqual(self.ev('state.items.length'), 0)
        self.assertEqual(self.loc('[data-photo-name]').input_value(), '검은 셔츠')
        self.ev("() => { Storage.prototype.setItem = window.write }")
        self.loc('#photo-save').tap()
        self.assertEqual(len(self.data()['items']), 1)

    def test_offline(self):
        self.page.wait_for_function("navigator.serviceWorker.controller !== null")
        self.assertIn('other-app-v1', self.ev('caches.keys()'))
        self.assertNotIn('jugan-kodi-v8', self.ev('caches.keys()'))
        self.start()
        self.tap('confirm-day')
        self.ctx.set_offline(True)
        self.page.reload(wait_until='domcontentloaded')
        self.assertTrue(self.loc('.confirmed').is_visible())
        self.assertTrue(self.data()['plan'][TODAY]['confirmed'])
        self.tap('week-sheet')
        self.assertEqual(self.loc('.plan-row').count(), 7)
        self.assertGreater(self.loc('.plan-row .garment').count(), 0)


if __name__ == '__main__':
    unittest.main()
