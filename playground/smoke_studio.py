"""Check the local Studio with Playwright. The compiler response is a fixture."""
from playwright.sync_api import sync_playwright
import argparse
parser = argparse.ArgumentParser()
parser.add_argument('--port', type=int, default=8787)
parser.add_argument('--channel', default=None)
args = parser.parse_args()
errors = []
pw = sync_playwright().start()
b = pw.chromium.launch(channel=args.channel, headless=True)
p = b.new_page(viewport=dict(width=1400, height=940))
p.on('pageerror', lambda error: errors.append(error))
p.route('https://**', lambda r: r.abort())
p.set_default_timeout(3500)
p.goto(f'http://127.0.0.1:{args.port}/', wait_until='domcontentloaded')
p.wait_for_selector('#example option', state='attached')
arms = [{'id': 'studio', 'name': 'Studio', 'doc': 'playground/README.md'}, {'id': 'bank', 'name': 'Bank', 'doc': 'docs/BANK.md'}, {'id': 'audit', 'name': 'Audit', 'doc': 'docs/FINANCIAL.md'}, {'id': 'onchain', 'name': 'Onchain', 'doc': 'docs/ONCHAIN.md'}, {'id': 'exactness', 'name': 'Exactness', 'doc': 'exactness/README.md'}, {'id': 'transparency', 'name': 'Transparency', 'doc': 'transparency/README.md'}, {'id': 'tap', 'name': 'Tap', 'doc': 'homebrew/README.md'}]
assert len(arms) == 7
p.fill('#source', 'say("test <em>")')
for a in arms:
    p.click('[data-arm=' + a['id'] + ']')
    assert p.locator('h1').inner_text() == a['name']
    assert p.locator('#guide').get_attribute('href').endswith('/' + a['doc'])
    assert p.locator('#guide').get_attribute('href').startswith('https://github.com/Slid-Phi-Labs/CuNIverse/blob/master/')
    if a['id'] == 'bank':
        p.fill('#source', 'print(123)')
    if a['id'] == 'onchain':
        for i, flag in enumerate(['ink', 'move', 'vyper', 'cairo', 'clarity', 'cadence']):
            p.locator('#tool-options select').select_option(index=i)
            assert '--emit-' + flag + '-ref' in p.inner_text('#tool-command')
        with p.expect_download() as dl:
            p.click('#save-source')
        assert dl.value.path().read_text() == 'say("test <em>")'
    if a['id'] == 'exactness':
        for box in p.locator('#tool-options input:checked').all()[::-1]:
            box.uncheck()
        assert p.is_disabled('#copy-command')
        p.locator('#tool-options input[value=js]').check()
        assert p.inner_text('#tool-command') == 'cuni check main.cuni --only js'
    if a['id'] == 'tap':
        p.select_option('#tool-options select', 'Cargo')
        assert 'cargo install cuni' in p.inner_text('#tool-command')
p.click('[data-arm=bank]')
assert p.input_value('#source') == 'print(123)'
p.click('[data-arm=studio]')
assert p.input_value('#source') == 'say("test <em>")'
p.route('**/api/run', lambda route: route.fulfill(json=dict(ok=True, phase='run', exactness='PASS', stdout=dict.fromkeys(('py', 'go', 'js'), 'same'), check_log='checked')))
p.press('#source', 'Control+Enter')
p.wait_for_selector('#seats.match')
p.click('[data-tab=stdout]')
assert 'checked' in p.inner_text('#out-stdout')
p.click('[data-book=critic]')
assert p.is_visible('#critic-input')
p.set_viewport_size(dict(width=390, height=845))
p.click('.mobile-nav')
p.click('[data-arm=bank]')
p.reload()
p.wait_for_selector('#mode-bank')
assert 'def add' in p.input_value('#source')
for width in [320, 390, 768, 996, 1100, 1400]:
    p.set_viewport_size(dict(width=width, height=820))
    for arm in [a['id'] for a in arms] + ['in', 'agent']:
        if p.is_visible('.mobile-nav'):
            p.click('.mobile-nav')
        p.click('[data-arm=' + arm + ']')
        p.wait_for_function('key=>document.querySelector("[aria-current=page]").dataset.arm===key', arg=arm)
        assert p.evaluate('document.body.scrollWidth<=innerWidth'), (width, arm)
assert not errors, errors
print('Verified commands, downloads, navigation, drafts, fixture result, direct bank.')
b.close()
pw.stop()
