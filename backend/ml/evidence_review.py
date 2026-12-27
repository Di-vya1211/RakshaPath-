"""Local research worksheet. Never writes to raw labels or starts training.
Proposed target: documented surface flooding/waterlogging affecting at least
one public street or neighbourhood in this city on the IST date. Not river
overflow, exact road status or a prediction. Independently check scope.
"""
import csv
from label_review import BASE, key, rows

LEADS = [["Jaipur","2024-08-01","Flooded streets and basement impacts","https://newsonair.gov.in/torrential-rains-in-rajasthan-jaipur-records-7-inches-of-rain-four-dead-in-rain-related-accidents/"],
    ["Gurugram","2025-07-09","Waterlogged road documented in a dated photograph","https://www.livemint.com/news/heavy-rain-leads-to-severe-waterogging-traffic-snarls-in-delhi-gurgaon-11752105207756.html"],
    ["Lucknow","2023-09-11","Multiple neighbourhoods reported standing water","https://timesofindia.indiatimes.com/city/lucknow/heavy-rain-lashes-lucknow-waterlogging-reported-in-several-areas/articleshow/103565612.cms"],
    ["Mumbai","2024-07-08","Waterlogged streets on Monday morning","https://indianexpress.com/article/cities/mumbai/mumbai-heaviest-rain-in-24-hours-in-5-years-train-bus-services-hit-schools-closed-9439703/"],
    ["Bengaluru","2024-10-21","Waterlogging on NR Road","https://timesofindia.indiatimes.com/city/bengaluru/bengalurus-streets-turn-into-flooded-canals-after-overnight-rain/articleshow/114436746.cms"],
    ["Chennai","2024-10-15","Overnight rain and standing water in the morning","https://www.dtnext.in/news/chennai/chennai-wakes-up-to-heavy-rains-waterlogging-on-october-15-807501"],
    ["Ahmedabad","2024-08-26","Parimal junction underpass flooded","https://indianexpress.com/article/cities/ahmedabad/gujarat-rain-vadodara-rescued-from-stranded-ahmedabad-underpass-9534403/"],
    ["Delhi","2025-05-25","Flooded streets around ITO","https://indianexpress.com/article/cities/delhi/waterlogged-roads-uprooted-trees-traffic-snarls-heavy-overnight-rain-delhi-10027871/"],
    ["Mumbai","2025-05-26","Waterlogging affected transport","https://indianexpress.com/article/cities/mumbai/trees-fall-walls-collapse-heavy-rain-mumbai-no-injuries-10029919/"],
    ["Mumbai","2025-08-18","Veera Desai Road flooding shown in dated photograph","https://indianexpress.com/article/cities/mumbai/heavy-rain-cripples-mumbai-traffic-goes-haywire-as-subways-roads-closed-10197631/lite/"]]

def run():
    folder = BASE/'processed/label_review_v1'
    cities = {r['location_id']:r['city'] for r in rows(BASE/'india_locations.csv','location_id city')}
    keys = {key(r) for r in rows(BASE/'processed/features_v1/complete_features.csv','location_id date_ist')}
    evidence = {(city,day):(note,url) for city,day,note,url in LEADS}
    groups = {}
    for r in rows(folder/'review_queue.csv','location_id date_ist city source_url existing_label'):
        k = key(r)
        if cities[k[0]] != r['city']:
            raise ValueError(f'City mismatch at {k}')
        if k in keys and not r['existing_label']:
            groups.setdefault(k,set()).add(r['source_url'])
    path = folder/'decisions.csv'
    fields = 'location_id date_ist city evidence_note source_ref other_sources flood reviewer review_detail'.split()
    if path.exists():
        print('Existing decisions.csv preserved. Review it before adding any new leads.')
    else:
        with path.open('x',encoding='utf-8-sig',newline='') as f:
            w = csv.writer(f)
            w.writerow(fields)
            for (loc,day),urls in sorted(groups.items(),key=lambda p:p[0][1]):
                city = cities[loc]
                note,url = evidence.get((city,day),('',sorted(urls)[0]))
                w.writerow([loc,day,city,note,url,' | '.join(sorted(urls-{url})),'','',''])
    print('Review file',path)
    seen = set()
    noted = 0
    counts = [0,0]
    for r in rows(path,' '.join(fields)):
        k = key(r)
        if k not in keys or cities[k[0]] != r['city'] or k in seen:
            raise ValueError(f'Invalid or duplicate city-day {k}')
        seen.add(k)
        noted += bool(r['evidence_note'])
        if not r['flood']:
            continue
        if r['flood'] not in ('0','1') or not all(r[c] for c in ['reviewer','source_ref','review_detail']):
            raise ValueError(f'Check decision, reviewer, source and review detail at {k}')
        counts[int(r['flood'])] += 1
    print('City-days',len(seen),'| With research notes',noted)
    print('Manual entries: flood',counts[1],'| monitored clear',counts[0],'| undecided',len(seen)-sum(counts))
    print('Raw labels unchanged. Do not infer clear days from lack of news or rainfall.')
if __name__ == '__main__':
    run()
