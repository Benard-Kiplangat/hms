const counties = 'Baringo|Bomet|Bungoma|Busia|Elgeyo-Marakwet|Embu|Garissa|Homa Bay|Isiolo|Kajiado|Kakamega|Kericho|Kiambu|Kilifi|Kirinyaga|Kisii|Kisumu|Kitui|Kwale|Laikipia|Lamu|Machakos|Makueni|Mandera|Marsabit|Meru|Migori|Mombasa|Murang’a|Nairobi|Nakuru|Nandi|Narok|Nyamira|Nyandarua|Nyeri|Samburu|Siaya|Taita-Taveta|Tana River|Tharaka-Nithi|Trans Nzoia|Turkana|Uasin Gishu|Vihiga|Wajir|West Pokot|Outside Kenya'.split('|');
const positions = 'Chef / Cook|Kitchen Assistant|Kitchen Steward / Dishwasher|Baker / Pastry Cook|Waiter / Waitress|Barista / Beverage Attendant|Restaurant Cashier|Receptionist / Front Desk|Housekeeper / Room Attendant|Cleaner|Laundry Attendant|Storekeeper|Purchasing / Procurement Assistant|Butchery Attendant / Butcher|Catering / Events Attendant|Security Officer|Maintenance Technician|Driver / Delivery|Supervisor|Hotel / Restaurant Manager|Accounts / Finance|Human Resources / Administration|Other Hospitality Role'.split('|');
const shifts = ['Any shift', 'Day shift', 'Night shift', 'Full-time', 'Part-time', 'Casual / on-call', 'Weekends only', 'Other availability'];

'use strict';
const $ = id => document.getElementById(id)
  , form = $('application')
  , field = name => form.elements.namedItem(name);
let id = crypto.randomUUID();
const list = (name, values, placeholder) => field(name).replaceChildren(new Option(placeholder,''), ...values.map(v => new Option(v,v)));
list('county', counties, 'Choose home county');
list('position', positions, 'Choose hospitality position');
list('availability', shifts, 'Choose working availability');
field('position').onchange = () => {
    const other = field('position').value === 'Other Hospitality Role';
    $('otherPosition').hidden = !other;
    field('positionOther').required = other;
}
;
field('availability').onchange = () => {
    field('availabilityNote').required = field('availability').value === 'Other availability';
}
;
form.onsubmit = async event => {
    event.preventDefault();
    const {letter, cv, ...fields} = Object.fromEntries(new FormData(form))
      , uploads = new FormData();
    if (!$('consent').checked)
        return;
    for (const [kind,file] of [['letter', letter], ['cv', cv]]) {
        if (!file?.name)
            continue;
        if (!file.size || file.size > 5 * 1024 * 1024) {
            $('status').textContent = 'Each attachment must be nonempty and no larger than 5 MB.';
            return;
        }
        uploads.append(kind, file, file.name);
    }
    uploads.append('candidate', JSON.stringify({
        ...fields,
        action: 'add',
        id,
        recruitmentConsent: true,
        experience: Number(fields.experience),
        salary: fields.salary === '' ? null : Number(fields.salary)
    }));
    $('submit').disabled = true;
    $('status').textContent = 'Sending your application…';
    try {
        const res = await fetch('/api/apply', {
            method: 'POST',
            body: uploads,
            signal: AbortSignal.timeout(90000),
            cache: 'no-store'
        });
        if (!res.ok)
            throw Error((res.headers.get('Content-Type') || '').includes('text/plain') ? await res.text() : 'Could not submit. Try again.');
        if (!(await res.json()).saved)
            throw Error('Receipt not confirmed. Try again.');
        form.reset();
        $('status').textContent = '';
        $('entry').hidden = true;
        $('done').hidden = false;
        $('received').focus();
    } catch (err) {
        $('status').textContent = err.name === 'TimeoutError' ? 'That took too long. Try again; your entries are still here.' : err.message;
    } finally {
        $('submit').disabled = false;
    }
}
;