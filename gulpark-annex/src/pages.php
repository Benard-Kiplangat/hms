<?php
function page_head(string $title): string
{
    return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        . '<title>' . esc($title) . '</title><style>'
        . '*{box-sizing:border-box}body{margin:0;background:#f7f4ee;color:#30211f;font:16px system-ui}'
        . 'header{background:#662c32;color:#fff4e8;padding:20px}header div,main{max-width:760px;margin:auto}h1{margin:0;font-size:24px}'
        . 'main{padding:18px 14px 40px}.panel{background:#fffdfa;border:1px solid #e7dfd4;border-radius:14px;padding:20px;margin:0 0 15px}'
        . 'table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:8px;border-bottom:1px solid #e7dfd4;vertical-align:top}'
        . 'input,button{font:inherit;width:100%;min-height:44px;padding:8px;border:1px solid #cabfb5;border-radius:8px;margin:4px 0 10px}'
        . 'button,.btn{background:#782f36;color:#fff;border:0;cursor:pointer;display:inline-block;text-decoration:none;padding:11px 14px;border-radius:8px;width:auto}'
        . '.sub{color:#624b43}.err{color:#923239}.sig{margin-top:50px;border-top:1px solid #30211f;width:260px;padding-top:6px}'
        . '@media print{header .btn,.noprint{display:none}body{background:#fff}.panel{border:0}}'
        . '</style></head><body>';
}

function render_receipt(array $app, string $kind): void
{
    $room = q_one('SELECT name FROM rooms WHERE id = ?', [$app['room_id']]);
    $rc = q_one('SELECT * FROM receipts WHERE application_id = ? AND kind = ?', [$app['id'], $kind]);
    if (!$rc) { http_response_code(404); echo 'Receipt not available yet.'; return; }
    $payments = q_all('SELECT * FROM payments WHERE application_id = ? ORDER BY id', [$app['id']]);
    $final = $kind === 'final';

    header('Content-Type: text/html; charset=utf-8');
    header('Cache-Control: no-store');
    echo page_head(($final ? 'Final receipt ' : 'Payment acknowledgment ') . $rc['number']);
    echo '<header><div><strong>Gulpark Annex Rentals</strong> · Bomet Town<h1>' . ($final ? 'Final signed receipt' : 'Payment acknowledgment') . '</h1></div></header><main><section class="panel">';
    echo '<table>';
    echo '<tr><th>Receipt no.</th><td>' . esc($rc['number']) . '</td></tr>';
    echo '<tr><th>Issued</th><td>' . esc((new DateTime('@' . $rc['issued_at']))->setTimezone(new DateTimeZone(cfg('timezone')))->format('j M Y, H:i')) . ' EAT</td></tr>';
    echo '<tr><th>Application</th><td>' . esc($app['reference']) . '</td></tr>';
    echo '<tr><th>Principal tenant</th><td>' . esc($app['name']) . ' · ' . esc($app['phone']) . '</td></tr>';
    echo '<tr><th>Room</th><td>' . esc($room['name']) . ' · ' . (int)$app['occupants'] . ' occupant(s) · from ' . esc($app['start_month']) . '</td></tr>';
    echo '<tr><th>Semester rent</th><td>' . esc(ksh((int)$app['total_amount'])) . '</td></tr>';
    echo '</table><h3>Payments</h3><table><tr><th>M-Pesa code</th><th>Type</th><th>' . ($final ? 'Verified' : 'Declared') . '</th><th>Status</th></tr>';
    foreach ($payments as $p) {
        $amt = $final ? ($p['amount_received'] !== null ? ksh((int)$p['amount_received']) : '-') : ksh((int)$p['amount_expected']);
        echo '<tr><td>' . esc($p['mpesa_code']) . '</td><td>' . esc($p['kind']) . '</td><td>' . esc($amt) . '</td><td>' . esc($p['status']) . '</td></tr>';
    }
    echo '</table>';
    if ($final) {
        echo '<p><strong>Total verified: ' . esc(ksh(verified_sum((int)$app['id']))) . '</strong>. Semester rent fully paid.</p>';
        echo '<div class="sig">Owner signature</div>';
    } else {
        echo '<p class="sub">This acknowledges that your payment code was submitted. It is not proof of payment. Your booking is confirmed only after the Owner verifies the payment and approves the application.</p>';
    }
    echo '<p class="noprint"><button onclick="window.print()">Print or save as PDF</button></p></section></main></body></html>';
}

function render_status_page(): void
{
    header('Content-Type: text/html; charset=utf-8');
    echo page_head('Application status · Gulpark Annex Rentals');
    echo <<<'HTML'
<header><div><strong>Gulpark Annex Rentals</strong> · Bomet Town<h1>Application status</h1></div></header>
<main>
<section class="panel" id="lookup">
  <p class="sub">Enter your reference and the phone number on your application.</p>
  <label>Reference<input id="ref" placeholder="GP-XXXXXX" autocapitalize="characters"></label>
  <label>Phone number<input id="phone" type="tel"></label>
  <button id="go">Check status</button>
  <p class="err" id="err" role="alert"></p>
</section>
<section class="panel" id="result" hidden></section>
<script>
const $ = s => document.querySelector(s);
const params = new URLSearchParams(location.search);
if (params.get('ref')) $('#ref').value = params.get('ref');
function el(tag, text, cls){ const e = document.createElement(tag); if (text) e.textContent = text; if (cls) e.className = cls; return e; }
async function post(url, body){
  const r = await fetch(url, {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body)});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(j.error || 'Something went wrong.');
  return j;
}
async function lookup(){
  $('#err').textContent = '';
  try {
    const d = await post('/apply/status', {reference: $('#ref').value, phone: $('#phone').value});
    const box = $('#result'); box.replaceChildren();
    box.append(el('h2', d.reference), el('p', d.status), el('p', d.room + ' · Rent ' + d.totalText + ' · Verified ' + d.paidText + ' · Balance ' + d.balanceText, 'sub'));
    const t = el('table'); t.append(Object.assign(el('tr'), {innerHTML: '<th>Code</th><th>Type</th><th>Status</th>'}));
    for (const p of d.payments) { const tr = el('tr'); [p.code, p.kind, p.status + (p.reason ? ' (' + p.reason + ')' : '')].forEach(x => tr.append(el('td', x))); t.append(tr); }
    box.append(t);
    const a = el('a', 'Payment acknowledgment', 'btn'); a.href = d.acknowledgment; box.append(a);
    if (d.finalReceipt) { const f = el('a', 'Final signed receipt', 'btn'); f.href = d.finalReceipt; f.style.marginLeft = '8px'; box.append(f); }
    if (d.canPay) {
      box.append(el('h3', 'Submit another M-Pesa code (balance or corrected code)'));
      const inp = el('input'); inp.placeholder = 'M-Pesa transaction code'; inp.autocapitalize = 'characters';
      const btn = el('button', 'Submit code'); const msg = el('p', '', 'sub');
      btn.onclick = async () => { try { const r = await post('/apply/balance', {reference: $('#ref').value, phone: $('#phone').value, code: inp.value}); msg.textContent = r.message + ' (' + r.amountText + ')'; lookup(); } catch (e) { msg.textContent = e.message; msg.className = 'err'; } };
      box.append(inp, btn, msg);
    }
    box.hidden = false;
  } catch (e) { $('#err').textContent = e.message; }
}
$('#go').onclick = lookup;
</script>
</main></body></html>
HTML;
}
