"""Tests for scripts/build_dataset.py with small synthetic files (no real data).

Run with: python -m pytest -q
"""

import importlib.util
import json
import re
import sqlite3
from pathlib import Path

import pandas as pd
import pytest

ROOT = Path(__file__).resolve().parents[1]


def load_script(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


bd = load_script("build_dataset")


def berkeley_text(baseline=10.0, months=None, header=True):
    """A file in the Berkeley Earth layout: '%' header lines, then year, month, anomaly, ..."""
    lines = ["% Synthetic file for tests", "% Temperatures are anomalies"]
    if header:
        lines.append(f"%% Estimated Jan 1951-Dec 1980 absolute temperature (C): {baseline} +/- 0.05")
    lines += ["%", " "]
    for year, month, anomaly in months or []:
        lines.append(f"  {year}    {month:2d}    {anomaly}  0.100       NaN    NaN")
    return "\n".join(lines) + "\n"


def full_year(year, anomaly):
    return [(year, m, anomaly) for m in range(1, 13)]


@pytest.fixture
def project(tmp_path, monkeypatch):
    """Point the script at an empty project tree in tmp_path."""
    for name, sub in [("RAW", "data/raw"), ("REFERENCE", "data/reference"),
                      ("PROCESSED", "data/processed"), ("APP", "app")]:
        path = tmp_path / sub
        path.mkdir(parents=True, exist_ok=True)
        monkeypatch.setattr(bd, name, path)
    (tmp_path / "data/raw/berkeley_earth").mkdir()
    (tmp_path / "data/raw/udacity").mkdir()
    return tmp_path


def write(path: Path, text: str) -> Path:
    path.write_text(text, encoding="latin-1")
    return path


# ---------- Berkeley Earth files ----------

def test_read_berkeley_returns_baseline_and_integer_months(tmp_path):
    f = write(tmp_path / "cell.txt", berkeley_text(12.34, full_year(1900, 0.5)))
    baseline, monthly = bd.read_berkeley(f)
    assert baseline == 12.34
    assert list(monthly.columns) == ["year", "month", "anomaly"]
    assert monthly["year"].dtype.kind == "i" and monthly["month"].dtype.kind == "i"
    assert monthly["month"].tolist() == list(range(1, 13))


def test_read_berkeley_accepts_negative_baseline(tmp_path):
    f = write(tmp_path / "cold.txt", berkeley_text(-1.5, full_year(1900, 0.0)))
    assert bd.read_berkeley(f)[0] == -1.5


def test_read_berkeley_rejects_month_out_of_range(tmp_path):
    f = write(tmp_path / "bad.txt", berkeley_text(10, [(1900, 13, 0.1)]))
    with pytest.raises(ValueError, match="Month outside"):
        bd.read_berkeley(f)


def test_read_berkeley_rejects_duplicate_months(tmp_path):
    f = write(tmp_path / "dup.txt", berkeley_text(10, [(1900, 1, 0.1), (1900, 1, 0.2)]))
    with pytest.raises(ValueError, match="Duplicate"):
        bd.read_berkeley(f)


def test_annual_series_keeps_only_complete_years(tmp_path):
    months = full_year(1900, 0.5) + full_year(1901, 1.0)[:9] + full_year(1902, -0.25)
    f = write(tmp_path / "cell.txt", berkeley_text(10.0, months))
    annual = bd.annual_series(f)
    assert annual["year"].tolist() == [1900, 1902]
    assert annual["avg_temp"].tolist() == [10.5, 9.75]
    assert (annual["months"] == 12).all()


def test_annual_series_drops_year_with_nan_month(tmp_path):
    months = full_year(1900, 0.5)
    months[3] = (1900, 4, "NaN")
    f = write(tmp_path / "cell.txt", berkeley_text(10.0, months + full_year(1901, 0.0)))
    assert bd.annual_series(f)["year"].tolist() == [1901]


def test_annual_series_rounds_to_two_decimals(tmp_path):
    months = [(1900, m, 0.001 * m) for m in range(1, 13)]  # mean anomaly 0.0065
    f = write(tmp_path / "cell.txt", berkeley_text(10.0, months))
    assert bd.annual_series(f)["avg_temp"].tolist() == [10.01]


# ---------- continents ----------

def write_city_list(project, rows):
    pd.DataFrame(rows, columns=["city", "country"]).to_csv(project / "data/raw/udacity/city_list.csv", index=False)


def write_continents(project, rows):
    pd.DataFrame(rows, columns=["country", "continent"]).to_csv(project / "data/reference/countries_by_continent.csv", index=False)


def test_build_continents_uses_aliases_spelling_and_americas(project):
    write_city_list(project, [["Rio De Janeiro", "Brazil"], ["Boston", "United States"],
                              ["Moscow", "Russia"], ["Toronto", "Canada"]])
    write_continents(project, [["Brazil", "South America"], ["United States of America", "North America"],
                               ["Russian Federation", "Europe"], ["Canada", "North America"]])
    cities = bd.build_continents()
    assert list(cities.columns) == ["city", "country", "continent", "continent_group"]
    assert cities["city"].tolist()[0] == "Rio de Janeiro"
    # The original country name stays; only the lookup uses the alias.
    assert cities["country"].tolist() == ["Brazil", "United States", "Russia", "Canada"]
    assert cities["continent_group"].tolist() == ["Americas", "Americas", "Europe", "Americas"]


def test_build_continents_fails_on_country_without_continent(project):
    write_city_list(project, [["Paris", "France"], ["Atlantis", "Atlantis"]])
    write_continents(project, [["France", "Europe"]])
    with pytest.raises(ValueError, match="Atlantis"):
        bd.build_continents()


def test_every_alias_points_to_a_different_name():
    assert all(k != v for k, v in bd.COUNTRY_ALIASES.items())


def test_city_cells_match_the_download_script():
    download = load_script("download_berkeley_earth")
    assert {c: cell for c, (_, cell) in bd.CITIES.items()} == download.CITY_CELLS


# ---------- whole build on synthetic files ----------

@pytest.fixture
def built(project):
    """Run the build steps on a synthetic project: every cell gets three full years."""
    raw = project / "data/raw/berkeley_earth"
    write(raw / "global_land.txt", berkeley_text(8.0, full_year(2000, 0.1) + full_year(2001, 0.2) + full_year(2002, 0.3)))
    for i, cell in enumerate(sorted({cell for _, cell in bd.CITIES.values()})):
        write(raw / f"{cell}.txt", berkeley_text(20.0 + i, full_year(2000, 0.0) + full_year(2001, 0.5) + full_year(2002, 1.0)))
    write_city_list(project, [["Campinas", "Brazil"], ["Amsterdam", "Netherlands"], ["Springfield", "Canada"],
                              ["Springfield", "United States"]])
    write_continents(project, [["Brazil", "South America"], ["Netherlands", "Europe"], ["Canada", "North America"],
                               ["United States of America", "North America"]])
    brazil = [[c, "XX", -20.0 - i, -45.0 - i] for i, (c, (country, _)) in enumerate(bd.CITIES.items()) if country == "Brazil"]
    pd.DataFrame(brazil, columns=["city", "state", "latitude", "longitude"]).to_csv(project / "data/reference/brazil_cities.csv", index=False)
    ring = [[-50 + i, -10 - (i % 2)] for i in range(8)] + [[-50, -10]]
    (project / "data/reference/brazil_outline.geojson").write_text(json.dumps(
        {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [ring]}}))
    annual = bd.build_annual()
    cities = bd.build_continents()
    bd.build_database(annual, cities)
    bd.build_app_data(annual, cities)
    return project, annual, cities


def read_app_data(project):
    text = (project / "app/data.js").read_text(encoding="utf-8")
    assert text.startswith("// Generated by scripts/build_dataset.py")
    return json.loads(re.search(r"window\.WEATHER = (.*);\n$", text, re.S).group(1))


def test_build_annual_has_global_and_every_city(built):
    _, annual, _ = built
    assert set(annual["series"]) == {"Global", *bd.CITIES}
    assert annual[annual["series"] == "Global"]["avg_temp"].tolist() == [8.1, 8.2, 8.3]
    assert annual[annual["series"] == "Global"]["country"].isna().all()


def test_build_database_matches_the_udacity_schema(built):
    project, annual, _ = built
    with sqlite3.connect(project / "data/processed/weather.db") as con:
        tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        assert tables == {"city_list", "city_data", "global_data"}
        assert con.execute("SELECT COUNT(*) FROM global_data").fetchone()[0] == 3
        n_cities = con.execute("SELECT COUNT(*) FROM city_data").fetchone()[0]
        assert n_cities == len(annual) - 3
        cols = [r[1] for r in con.execute("PRAGMA table_info(city_data)")]
        assert cols == ["year", "city", "country", "avg_temp"]


def test_sql_files_run_on_the_built_database(built):
    """Every named query in sql/ (split as the notebook does) runs on the generated schema."""
    project, _, _ = built
    with sqlite3.connect(project / "data/processed/weather.db") as con:
        names = []
        for path in sorted((ROOT / "sql").glob("*.sql")):
            queries = dict(re.findall(r"-- name: (\w+)\n(.*?;)", path.read_text(encoding="utf-8"), re.S))
            assert queries, path.name
            for name, query in queries.items():
                con.execute(query).fetchall()
                names.append(name)
    assert "change_vs_1854_1900" in names and "moving_average" in names


def test_app_data_has_what_app_js_reads(built):
    project, _, _ = built
    data = read_app_data(project)
    assert set(data) == {"series", "brazil", "continents", "cityCount", "cityNames", "countryCount", "duplicates", "brazilMap"}
    assert list(data["series"])[0] == "Global"
    for s in data["series"].values():
        assert len(s["years"]) == len(s["temps"])
    by_city = {c["city"]: c for c in data["brazil"]}
    assert by_city["Campinas"]["cell"] == by_city["Guarulhos"]["cell"]
    assert by_city["Campinas"]["min"] <= by_city["Campinas"]["avg"] <= by_city["Campinas"]["max"]
    assert data["cityCount"] == 4 and data["cityNames"] == 3 and data["countryCount"] == 4
    assert data["duplicates"] == [{"city": "Springfield", "country": "Canada"},
                                  {"city": "Springfield", "country": "United States"}]
    assert {c["continent"]: c["cities"] for c in data["continents"]} == {"Americas": 3, "Europe": 1}
    assert data["brazilMap"]["path"].startswith("M") and data["brazilMap"]["path"].endswith("Z")


def test_read_berkeley_names_the_file_when_the_baseline_line_is_missing(tmp_path):
    # A truncated download or a new file layout used to end in "'NoneType' object has no attribute 'group'".
    f = write(tmp_path / "truncated.txt", berkeley_text(10, full_year(1900, 0.1), header=False))
    with pytest.raises(ValueError, match="truncated.txt"):
        bd.read_berkeley(f)
