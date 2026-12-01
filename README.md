# ParkCare Audit

ParkCare Audit helps NYC Parks facilities coordinators plan field checks of women's park restrooms. When a caregiver needs a changing table, an inspection record can help a coordinator decide what to verify. The tool gives each room its own dated history and turns selected records into a checklist for a site visit.

[Open the live workspace](https://zcqsaz.github.io/parkcare-audit/web/) · [Watch the 2:29 walkthrough](https://youtu.be/a-OoutCqMI4) · [Source repository](https://github.com/zcqsaz/parkcare-audit)

![Room-specific inspection records at McCarren Park](release/capture/03-mccarren-w2.png)

## Run locally

From the project directory, start a local server with Python 3:

```powershell
python -m http.server 8766 --bind 127.0.0.1 --directory web
```

Open [http://127.0.0.1:8766](http://127.0.0.1:8766). The browser reads the bundled snapshot. The map, filters, shortlist and CSV export run locally. The `web/` directory can also be served by a static host.

## Inspect and plan

1. Search for a park or inspection area, or filter by borough and latest recorded condition. Use the inspection age filter to surface older records.
2. Open a room to see its station and room codes, latest inspection date, recorded table count if known, and past observations. Map markers locate inspection areas.
3. Add rooms to the field checklist and export a CSV. The export preserves the recorded facts alongside blank fields for the next visit. A shortlist is stored in the current browser.

## Data and reproducibility

The snapshot has **16,001 room inspections** for **905 women's restroom room IDs** at **857 inspection areas**, from January 5, 2018 through August 31, 2026. A room ID combines the inspection area, comfort station number and the source room code (W1–W3). A room's displayed condition uses its latest inspection. For an open room, a zero table count indicates no table was recorded, and a missing count leaves the condition incomplete. Data represent sampled NYC Parks inspections. The map locates park or zone areas, and inspection facts apply to the recorded visits. Changing table count and wheelchair accessibility are separate facility attributes.

Room records and inspection dates come from the NYC Department of Parks and Recreation. Location names and map points are joined by the inspection area ID. The points are derived from the mapped inspection areas, and the borough shorelines come from NYC Department of City Planning. [Room inspections](https://data.cityofnewyork.us/d/yp6n-7jdy) · [Inspection visits](https://data.cityofnewyork.us/d/yg3y-7juh) · [Mapped inspection areas](https://data.cityofnewyork.us/d/buk3-3qpr) · [Unmapped inspection areas](https://data.cityofnewyork.us/d/xs5m-jrpm) · [Borough boundaries](https://data.cityofnewyork.us/d/gthc-hcne)

```powershell
python .\build_data.py
```

The build verifies the two frozen inspection files against the SHA-256 values in `validation.json`, then regenerates `web/data.json` using the bundled `geography.json.gz`. Only an explicit `python .\build_data.py --refresh-geography` contacts NYC Open Data and refreshes the geography cache. That command uses the `requests` and `shapely` packages. The standard rebuild and local server require Python's standard library.

The exploratory forecast in `check_inspections.py` and `validation.json` is separate research. In the 2024 and 2025–August 2026 holdouts, it improved failure average precision from 0.676 to 0.733 and from 0.637 to 0.698 versus the last inspection baseline. Brier error increased from 0.178 to 0.194 and from 0.191 to 0.199. ParkCare Audit bases the checklist on recorded conditions and user-selected filters.

## Demo outline

The published walkthrough runs 2 minutes 29 seconds. It uses captured application screens, synthesized narration, English captions and an excerpt of an actual downloaded CSV. The source images, CSV, MP4, SRT and Windows video-building script are in `release/`.

| Time | Screen and narration |
| --- | --- |
| 0:00–0:25 | Open the dashboard. “When a park changing table is missing or the room is closed, caregivers have to improvise. ParkCare Audit helps facilities coordinators choose what to verify on their next field visit.” |
| 0:25–0:55 | Search for `McCarren` and open `B058-ZN03`. “Both rooms were inspected on June 13, 2026. Station 1, room W1 recorded one table. Station 2, room W2 recorded zero. The map marks the inspection area and the list keeps the rooms separate.” Show the W2 inspection history and add W2 to the checklist. |
| 0:55–1:25 | Clear the search, search for `Bendheim`, and choose **Incomplete record**. “The July 30 inspection says the room was open, but the table count is blank. An older count cannot fill in that field.” Add W1. |
| 1:25–1:50 | Clear the filters, search for `Fort Greene`, and choose inspections older than 730 days. Show station 2, room W2, whose latest record is May 25, 2019. “Record age is another reason to schedule a visit, even when we have a count on file.” Add W2. |
| 1:50–2:20 | Open the checklist and export the CSV. Show the recorded inspection dates and the blank fields for visit date, door status, working table count, and notes. “This is the handoff for field staff. They can record fresh observations and report back which rooms need attention.” |

## Credits

Yizhou Zhang (张逸舟) is the InnovateHER entrant and project owner. Gemini 4 Neon (XHigh) assisted with product design and frontend implementation. OpenAI Codex assisted with the snapshot build and integration review.
