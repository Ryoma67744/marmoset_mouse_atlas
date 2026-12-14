# Cortical layer data and MSI–ST ROI comparisons

Open **層別データ** from the Atlas home page, 3D section controls, or individual Image Viewer. The page is also available at `comparison/index.html`. Each entry opens a new tab. This directory is a static page and is included by the Pages and offline builds. Use the offline server rather than a `file://` URL to load the additional local gene files.

## Registered pairs

`../lib/msi-st-pairs.js` is the navigation registry: six original and six anatomical references, plus 18 review choices matched by exact project ID. A different project with the same display name is not automatically matched. Missing/unknown/contradictory explicit identifiers show a message rather than an unrelated section.

The query accepts `project`, `section`, `st`, an optional `from=stack3d|viewer`, and `view=roi` to open the ROI tab. T503 normally uses Cor_2_3. Open `comparison/index.html?st=T503&msiReference=Cor_2_2&view=roi` to select the optional nearby reference. A supplied section overrides the last-viewed section saved in this browser. Changing the section updates the URL. Gene selection, range settings, and molecule display settings remain in this browser's local storage. URLs encode the paired section, not an entire analysis session.

### Review choices in v2.65.0

The section menu and gallery separate 12 accepted choices from 7 conditional and 11 deferred ones. The 18 review choices use 11 public ST packs. `getPairsForSt` lists all MSI choices for a section. With a bare ST ID the defaults are Cor_8_4 for T471, Cor_13_5 for T432 and Cor_13_10 for T421. An explicit project or section resolves the exact pair. The nearby T503 reference retains its original URL format.

Conditional suggestions require an explicit check. Deferred choices open with ST-only regions. A project ID scopes saved comparisons, and exports record the disposition, reason and excluded coordinate count. The 11 review packs have 85,385 retained bins from 85,423 records. We isolate both observations at each conflicting position before creating a map or ROI. The audit block keeps their original sources and counts.

| Section | Conflicting source labels | Positions |
| --- | --- | --- |
| T470 | cortical TH and Mgn | 5 |
| T452 | ReI and Pu, Tha and Cd | 4 and 3 |
| T450 | GI and Pu | 7 |

The public Viewer supplies cortical display vectors for 97 genes, or 96 on T421 and T469 where cortical HTR3C is unavailable. T469 retains HTR3C for its 180 striatal bins, all measured zeros. Its cortical HTR3C is missing. The manifest lists genes unique to the quantitative panel in `rawOnly`. We check the full coordinate order, annotations, RNA totals and detected feature counts against the source audit before filtering. Only separately verified, source-specific counts enter a quantitative ROI. Each summary reports its measured denominator. All 11 suggested areas on the seven conditional choices support 97 genes after coordinate exclusion.

| ST | Verified sources for ROI summaries |
| --- | --- |
| T499, T425, T423, T421 | Cortex (96 genes on T421, 97 on the other three) |
| T471 | Thalamus |
| T470, T452, T450 | Thalamus and striatum |
| T469, T468, T432 | Striatum |


### Anatomical comparisons added in v2.64.0, with expanded coverage in v2.65.0

The six anatomical references below have approved comparison areas. They open in **ROI比較**. Their references were selected by anatomical appearance and section order. The specimens are different. The pairing establishes no pointwise correspondence, does not resample data and does not transfer MSI contours. No predicted expression or gene intensity threshold defines the ST masks.

| MSI | ST | Approved automatic ROI and bin counts | Quantitative coverage of approved areas |
| --- | --- | --- | --- |
| Cor_1_9 | T511 | V1 2758, V2 3499 | V1 and V2 |
| Cor_2_1 | T506 | V1 2535, V2 3189 | V1 and V2 |
| Cor_7_4 | T474 | Tha 637 | Tha |
| Cor_9_4 | T460 | Cd 357, Tha 1839 | Cd and Tha |
| Cor_11_6 | T454 | Cd 761, Pu 1079, Tha 1121 | Cd, Pu and Tha |
| Cor_12_4 | T451 | Cd 506, Pu 760 | Cd and Pu |

**STのROIを自動作成** previews candidates, measured bin counts and eight-connected components. It suggests a saved MSI ROI only when the approved alias is unique and the corresponding mask is available. The exact ST bin set is the union of the selected labels intersected with any layer and optional polygon constraints. Disjoint components and holes are retained. An absent MSI layer leaves a standalone ST selection. Manual groups persist on append. Repeated additions are skipped and the latest unedited batch can be undone. Version 2 settings accept version 1 input after validating section, project and data fingerprints.

The separate compressed packs in `data/layer-analysis/extra-*.json.gz` load on selection. The viewer checks their SHA-256 against `extra-manifest.js` and enforces the section, source and bin order. The 12 approved regions retain the same coordinates and labels. Settings saved for T451, T454, T460 and T474 may require review because their data digests changed. These packs support regional comparisons, with no whole-transcriptome layer table.

### Quantitative sources and reproducibility

- **Cortex**. The Viewer integers for T506, T511, T499, T425, T423 and T421 match H5AD per-bin totals, detected gene counts, index pointers, labels, coordinates and ordering. Direct comparison of X covers the first 46 bins of T506, 18 of T499 and 10 of each other section, across all genes. These contiguous rows are a limited check. The full dense matrix digest identifies the Viewer matrix only.
- **Thalamus and striatum**. The selected RNA/counts columns come from public STDS0000395 RDS files. The range readers pin the compressed intervals, resolve DEFLATE history dependencies by integer and ordering constraints, and reject ambiguous values. They check full gene and bin order, strict gene indices, per-bin nonzero counts and total RNA before selecting panel genes. No inference from a nearby section is used. Interval hashes do not verify whole-file CRCs.
- **Rebuilding**. Follow the commands in `scripts/pack-st-six.py`. Supply the original metadata archives and local H5AD and RDS files. The range readers are `scripts/extract-st-deep.py`, `scripts/extract-st-thalamus-ranges.py` and `scripts/extract-striatum.py`. An alternative is `scripts/extract-st-deep-full.py`, which verifies the complete RDS digests. Cortex checks use `scripts/verify-st-cortex.py`. Packing requires a pinned canonical SHA-256 for each verified panel along with matching bin IDs, feature counts and library totals. Rebuild each group with the default or `--review` switch. The public packs contain no MSI data.

## MSI access and current project state

- MSI values, thumbnails, and saved ROI geometry are **not embedded in the public comparison assets**. `msi-project.js` reads the registered project's metadata and raster blobs from the current browser's `ProjectStorage` (IndexedDB), using the existing origin and offline workspace namespace. It does not sign in, contact the cloud, save project changes, or upload data.
- Open the registered section in the individual viewer or 3D page first so its data is available in that browser. If a direct comparison link has no local project data, the page offers the individual viewer link; after that page finishes loading, use **MSI・ROIを再読込** or reload the comparison page. The comparison never substitutes an exported snapshot for unavailable project data.
- The displayed MSI and ROI come from the locally saved project state when loaded. Save changes in the individual viewer, then use **MSI・ROIを再読込** or reload comparison to reflect them. Unsaved edits and later changes in another tab are not automatically mirrored. This is the current browser's stored state, not a claim that the cloud has been refreshed.
- The MSI map and the original layer summary always use raw 5-HT, DA, NE and D4-5-HT signals (a.u.). The ROI comparison can also summarize valid saved corrections. Display ranges, colors, opacity and Otsu settings do not enter these measurements.

## ST data and interpretation

- ST: [MCCSTA](https://db.genomics.cn/stomics/mccsta/), datasets T420, T430, T462, T479, T503, T512 from [the paper](https://doi.org/10.1126/science.aea2673). The page includes spatial coordinates, annotations, all six catalogs, and the initial 20 genes.
- **T462 / Cor_9_3** combines cortex, thalamus, and striatum into one ST map with one display range per selected gene. All 32,891 genes in the union of the three source catalogs are packaged as local compressed files and loaded on demand; T462 does not require the official expression API. The offline package includes those files.
- The other five original sections show cortical bins. T503 ships its 30,009 spatial gene vectors in 118 local raw-count shards. T420, T430, T479 and T512 have smaller verified ROI panels. The spatial map can also request additional vectors from the official public schema/data API. Returned coordinates must exactly match the bundled section before accepting expression data for display. Those requests require internet access and upstream CORS availability.
- T462 displays the audited raw RNA counts from H5AD `X` and each RDS object's `RNA/counts`. Integrated, imputed, and normalized `RNA/data` matrices are not mixed into this display. The display's `log1p` option changes color scaling only. T503 also displays raw H5AD counts. Additional spatial vectors fetched on demand for the four API-backed sections retain the original viewer units. A zero is not proof of biological absence.
- Source catalogs differ. A gene absent from one source is unavailable in those bins, not a measured zero; unavailable bins are excluded from detection-rate denominators. Loading errors are shown separately and can be retried. MSI and ST are different specimens, are independently fitted, and are **not spatially registered**.
- Gene descriptions include NCBI marmoset annotations and explicitly labeled general functions with human references; they do not establish cell identity or experimental function in marmoset.

### Unified T462 audit (2026-11-17)

The complete `T462.h5ad`, `obj_Thalamus.rds`, and `obj_Striatum.rds` files were obtained from the [official distribution directory](https://ftp.cngb.org/pub/SciRAID/stomics/STDS0000395/). Both RDS gzip streams passed a complete CRC32/ISIZE read. T462 was selected using the stored sample identifiers and observation IDs.

| Source | T462 bins | Source feature catalog | Region labels | Total raw counts |
| --- | ---: | ---: | --- | ---: |
| Cortex (`T462.h5ad`) | 8,407 | 29,724 | Existing cortical labels | 169,656,337 |
| Thalamus (`obj_Thalamus.rds`) | 2,647 | 31,738 | Tha 2,023; Lgn 624 | 26,221,044 |
| Striatum (`obj_Striatum.rds`) | 283 | 32,226 | Cd only; no Pu in T462 | 3,190,407 |
| Combined | **11,337** | **32,891 in the union** | Available cortex, Tha, Lgn, and Cd | **199,067,788** |

Counts are finite nonnegative integers. Per-bin total counts and detected-feature counts agree exactly with each source's QC metadata. Coordinates are retained without translation, reflection, rotation, scaling, or interpolation. All bins are unique within and across the three sources. Thalamus and striatum positions are consistent with the authors' T462 figures. These checks support one ST map; they do not establish MSI registration or whole-section coverage.

The complete cortex coordinates and the 20 previously bundled gene vectors match the official viewer exactly, including row order. Existing viewer cortical annotations are preserved: 358 bins are labeled `L2-Allo` in the viewer but `L2/3/4` in the H5AD. This source-label difference is retained in provenance rather than silently relabeling the existing view. Subcortical bins use the original `Tha`, `Lgn`, or `Cd` region labels and the layer category `対象外（皮質下）`; numeric clusters are not presented as named nuclei.

Among the six original pairs, only T462 is present in these two subcortical RDS objects. This does not establish biological absence or the absence of other public sources for the remaining sections. The application shows the **available cortex + thalamus + striatum subsets**, not a reconstructed whole section. Missing tissue is left blank.

### Earlier cortical coverage audit (2026-11-16)

The v2.45.0 page displayed cortical bins. Direct inspection of all six [official Coronal Bin200 H5AD files](https://db.genomics.cn/stomics/mccsta/download/) confirmed that their spatial coordinates exactly match the bundled viewer coordinates, including row order. Every observation has a cortical layer annotation; none supplies additional subcortical coordinates. At that audit, T479 was downloaded completely; the other five were inspected through validated HTTPS range reads of their HDF5 metadata, spatial arrays, and annotation arrays without downloading their expression matrices. T462 was subsequently downloaded and audited in full as described above.

| Section | Spatial bins | Features |
| --- | ---: | ---: |
| T420 | 4,410 | 27,624 |
| T430 | 6,101 | 28,887 |
| T462 | 8,407 | 29,724 |
| T479 | 7,964 | 29,777 |
| T503 | 7,205 | 30,009 |
| T512 | 6,225 | 29,628 |

Layer names are L1–L6, with an additional combined `L2/3/4` label in T462. A whole-brain acquisition reported by the study does not make these processed cortical matrices whole-section datasets. Whole-section display must use independently verified, uncropped source coordinates and expression; do not relabel the current cortical data as full coverage or invent values in missing regions.

The complete official `T479.gem.gz` (2,580,567,648 bytes; SHA-256 `0092f7e8b9240e2eb4e164dc24585fa24b44de4b93b9d7a063c2cf94486b050b`) was also audited. All 95,072,145 records, including 47,692,666 records with `cell_label=0`, fall in the same 7,964 cortical bins after nearest-bin aggregation of `rx/200, ry/200`. There are zero additional bins or counts outside that set. The total MIDCount is 131,860,014, and every bin total exactly matches the H5AD. All six recommended genes plus TH, TPH2, SLC6A3, and SLC6A4 also match exactly in every bin. Gzip CRC32/ISIZE verification passed. This complete-file conclusion applies to T479 Bin1; the other five Bin1 files remain unaudited in full. The separate subcortical RDS audit is described above.

## Files and distribution

`index.html` contains the page and paired-section metadata. `bootstrap.js` contains the gzip/base64 public ST and gene-annotation package plus the numeric MSI renderer; it contains no user MSI raster values. `data/t462/manifest.js` contains the unified coordinates, annotations, source catalogs, initial genes, file checksums, and provenance; compressed gene files in the same directory contain all T462 RNA counts. `st-data.js` validates and loads those files, retaining source-specific availability. `scripts/pack-t462-st.py` regenerates them from the audited count matrices. The original multi-gigabyte H5AD/RDS files are not included in the repository or browser package.

`msi-project.js` adapts the current local project for display. `app.js` and `styles.css` implement the comparison UI, and `route.js` handles navigation. `tests/msi-st-public-assets.test.js` guards against accidentally bundling saved MSI images, values, or ROI geometry in these public assets. T462 data/provider tests validate the packaged counts, coordinates, missing-versus-zero semantics, and loading failures.

The same comparison code is included in Pages and offline builds. Public release files do not include users' MSI data. The existing complete offline workspace export intentionally packages the selected workspace's data separately, under its existing export behavior. Keep project data in that workspace or browser storage, not in comparison source assets.

Run `npm test` for repository checks and `npm run build:pages` for the deployment package. Publishing is performed by the existing main-branch Pages workflow; local source changes alone do not update the public app.

## Cortical layer tables and downloads

Select a section and one of L1–L6. Each gene has a zero-inclusive mean CP10k, detected bin count, total bin count and detection percentage. The table includes all genes in the cortical catalog. A layer pools the sampled cortex. T462 uses only bins with an individual cortical layer annotation. V1 and V2 are anatomical regions and do not enter the layer list.

Download one layer or all six from the selected section. CSV uses one row per section, layer and gene. An Excel workbook opens with a Japanese guide (「説明」) listing the selected section, included layers and the contents of each exported sheet. It defines the per-gene measurements and units, the Metadata keys, and the MSI_ROI fields when that sheet is present. Each requested layer has its own expression sheet. Metadata records the normalization and data source. Searches and table pagination affect the on-screen view only. ST extraction works independently of local MSI data.

For a registered MSI region, the page can also report the selected molecule’s raw median and finite-pixel count from browser storage. Missing ROI boundaries or signal retain a missing status. T503 can use Cor_2_2 as an optional MSI source, alongside its registered Cor_2_3 source.

## ROI comparison

Select **ROI比較** beside **層別データ**. The two samples have independent coordinate systems. Comparing annotations or drawing ST polygons does not register either sample or transfer the MSI contours. Interpret each comparison as two descriptive summaries of independently selected anatomy. Pixel counts and spatial bin counts are sampling units, not biological replicates.

1. For up to 12 named groups, pair a saved MSI ROI (or the measured field) with an ST annotation. Use **STのみ** when MSI data or the intended ROI is missing. **V1・V2を候補に** suggests two groups for review. A unique matching MSI ROI can be preselected. Check both maps before running the comparison.
2. Select the whole region, one layer, or all six layers. A layer filter intersects the MSI mask with the effective layer resolved by `MSIRaster.roiMask`. Missing or invalid MSI boundaries make that side unavailable. The ST annotation filter is independent.
3. For custom ST areas use **ROI作成** above the ST map, place at least three vertices, adjust by dragging and confirm. **自由ROIで限定** combines selected polygons by union, then intersects them with the region and layer. The editor supports undo, cancel, edit, duplicate and delete. Each polygon holds 3–512 vertices in native ST coordinates. At most 64 polygons are stored per comparison. A bin counts once per group when its center lies inside or on a boundary. Empty intersections yield NA. The editor preview counts bins before applying region and layer filters.
4. Choose molecules, genes and units. Paste up to 48 distinct genes in display order or apply and save named sets. **選択した対応で比較** computes the profiles, heatmap, numeric tables and QC report. Selecting a value highlights both ranges. The optional 100% scale uses each series' maximum, separately for each group in layer profiles. Raw table values survive display changes. Missing entries remain gaps.

### Scope and units

| Measurement | Definition |
| --- | --- |
| Raw MSI | The median or mean of finite values for the selected channel, including measured zeros. Geometric size and measured pixels are separate. |
| Saved MSI correction | Mean over pixels eligible under the stored profile using the shared normalization and scope checks. Check method, unit, valid count and reasons for exclusion. Missing or stale profiles give NA. Inspect the internal standard in raw mode. |
| Exploratory 5-HT / D4 | Mean of per-pixel 5-HT divided by D4-5-HT where both values are finite and D4 is positive, with a compatible grid. This reference-only mode bypasses the saved correction's minimum and saturation rules. |
| Mean CP10k | For each eligible ST bin, divide the measured gene count by the bin's **full** RNA library size and multiply by 10,000. Average over eligible bins including measured zeros. |
| Detection rate | Percentage of eligible bins with a positive count. Unavailable genes and invalid library sizes are excluded. |

The six original sections retain full cortical gene summaries for L1–L6. Whole V1 or V2 summaries are also used when available and the selected bins match the precomputed group exactly. For custom ROI or area-by-layer scopes, `roi-st.js` uses local, verified raw vectors and bin totals. Unverified display API values never enter this calculation.

| Section | Spatial counts available for custom selections |
| --- | --- |
| T462 | 32,891 genes across the three catalogs. Eligibility varies by source. Cortex, thalamus and striatum carry separate bin totals. |
| T503 | All 30,009 genes. Bin totals were recomputed from the 118 count shards. |
| T420, T430 | 96 genes each, including HTR1B. |
| T479, T512 | 97 genes each, including HTR1B. |

### Saving and exporting

**条件の保存・読込** stores named conditions locally, scoped to the workspace and selected pair. Export the comparison JSON to move settings between browsers. This file contains the ST polygons, MSI ROI identifiers, gene order and settings, with fingerprints for the source data. Restore uses the same inputs and recomputes results. A different project ID, pairing, source revision, ROI geometry or correction can invalidate a saved comparison. Recheck the ranges before creating a new one. The usual project ZIP and complete offline workspace export do not carry these comparison settings.

**Excel** and **CSV一式（ZIP）** contain seven tables covering the guide, scopes, MSI, ST, QC, conditions and genes. Join measurements within an export by `comparison_id` and `scope_id`. Blank measurements denote missing values. Settings and scope rows include user-defined labels and ST geometry, so review outputs before sharing them. Use SVG or PNG to save the chart in its displayed units.

## Rebuild the released public data

Use Python 3.11+ with NumPy, h5py and SciPy (including `scipy.stats.false_discovery_control`). Obtain the six named H5AD files from the [official MCCSTA distribution](https://ftp.cngb.org/pub/SciRAID/stomics/STDS0000395/). Run from the repository root, supplying the original filenames. The summary generator checks each file against its recorded SHA-256 and matches its coordinates, annotation, library sizes and initial map values.

```sh
for section in T420 T430 T462 T479 T503 T512; do
    python scripts/build-st-layer-data.py "/path/to/data/${section}.h5ad"
done
python scripts/pack-t503-spatial.py /path/to/data/T503.h5ad
OPENBLAS_NUM_THREADS=1 python scripts/validate-t503-spatial.py /path/to/data/T503.h5ad comparison/data/layer-analysis/t503-spatial-validation.json --publish comparison/data/layer-analysis
```

### Build the ROI files

Run from the repository root after preparing the public ST inputs. This rebuilds `comparison/data/layer-analysis/roi-panel-v1.json` and its hashed count files. The T503 library sizes are derived from the existing shards, and T462 reads per-source counts directly from its manifest.

```sh
python scripts/pack-st-roi.py /path/to/data/T420.h5ad /path/to/data/T430.h5ad /path/to/data/T479.h5ad /path/to/data/T512.h5ad
```

Alternatively, build from the four official API responses stored as `T420.json`, `T430.json`, `T479.json` and `T512.json`. Add `--download` to fetch them first. The build verifies coordinate and annotation order, initial vectors, and the per-gene means and detection counts for every published group against the H5AD-derived summaries.

```sh
python scripts/pack-st-roi.py --api-dir /path/to/official-api-responses
```

Run both `npm test` and `npm run test:browser` to check the comparison logic and UI. Check the Pages and offline builds with `npm run build:pages` and `npm run build:offline`.
