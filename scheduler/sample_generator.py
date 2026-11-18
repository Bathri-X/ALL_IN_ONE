"""Sample master-data Excel (Students + Coaches sheets) in the engine's import format.

Used by tests/test_ingestion.py. Rebuilt for Clevermate from the old engine's generator with pseudonymous names only
(no real coaches or students, no old branding): the rows keep the same shapes — official level names, batch types
G / L (Squad) / I, weekly availability windows, coach day limits — so the parser is exercised the same way.
"""
import os

import pandas as pd

DEFAULT_TEMPLATE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sample_data", "clevermate_template.xlsx")

_WEEK = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def _coach(name, levels, capacity, day_max, sat_max, sun_max, sunday, timings, comment):
    row = {"Coach Name": name, "Levels Handled": levels, "Monthly Class Capacity": capacity}
    for d in _WEEK[:5]:
        row[f"{d} Max"] = day_max
    row["Saturday Max"] = sat_max
    row["Sunday Max"] = sun_max
    row.update({"Sunday Preference": sunday, "Preferred Timings": timings, "Special Comments": comment, "Temporary Exceptions": ""})
    return row


def _student(n, level, batch, required, days, tournament="No", comment=""):
    row = {"Student ID": f"STU{n:03d}", "Student Name": f"Sample Student {n:02d}", "Student Level": level, "Batch Type": batch,
           "Region/TimeZone": "IST", "Required Classes": required}
    row.update({d: days.get(d, "Not Available") for d in _WEEK})
    row.update({"Tournament Preference": tournament, "Additional Comments": comment})
    return row


EVE = "05:00 PM – 09:00 PM"


def generate_sample_excel(output_path: str = DEFAULT_TEMPLATE_PATH):
    os.makedirs(os.path.dirname(output_path) or ".", exist_ok=True)

    coaches = [
        _coach("COACH ALPHA", "Basic 1, Basic 2, Beginner 1, Beginner 2, Early Intermediate 1", "60 - 90", 4, 5, 2, "Available", "Evening (4 PM - 9 PM)", "Lead for Beginner batches"),
        _coach("COACH BRAVO", "Beginner 1, Beginner 2, Early Intermediate 1, Early Intermediate 2, Intermediate 1, Intermediate 2", "70 - 78", 4, 5, 0, "No Sunday Tournaments", "Midday & Evening", "Avoid Sunday tournament assignments"),
        _coach("COACH CHARLIE", "Early Intermediate 2, Intermediate 1, Intermediate 2", "35 - 40", 3, 4, 2, "Available", "Evening (6 PM - 9 PM)", "Senior coach for Intermediate levels"),
        _coach("COACH DELTA", "Beginner 2, Early Intermediate 1, Intermediate 1, Intermediate 2", "30 - 60", 3, 4, 0, "No Sunday Tournaments", "Evening", "Avoid Sunday tournament assignments"),
        _coach("COACH ECHO", "Basic 1, Basic 2, Beginner 1, Beginner 2", "60 - 90", 4, 5, 2, "Available", "Morning & Evening", "Top priority for Basic levels"),
        _coach("COACH FOXTROT", "Basic 1, Basic 2, Beginner 1", "30 - 60", 3, 4, 2, "Available", "Morning (6 AM - 8 AM) & Evening", "Available for early morning slots"),
        _coach("COACH GOLF", "Basic 1, Basic 2, Beginner 1, Beginner 2, Early Intermediate 1, Early Intermediate 2, Intermediate 1, Intermediate 2, Advanced", "30 - 100", 4, 5, 2, "Available", "All Operating Hours", "Teaches every level"),
        _coach("COACH HOTEL", "Basic 1, Basic 2, Beginner 1", "16 - 20", 2, 3, 1, "Available", "Evening", "Part-time coach"),
        _coach("COACH INDIA", "Basic 1, Basic 2, Beginner 1, Beginner 2, Tournament", "20 - 40", 2, 3, 2, "Available", "Evening", "Tournament only"),
    ]

    mwf = {"Monday": EVE, "Wednesday": EVE, "Friday": EVE, "Saturday": "No Preference"}
    early = {"Monday": "06:00 PM – 08:00 PM", "Tuesday": "06:00 PM – 08:00 PM", "Thursday": "06:00 PM – 08:00 PM", "Saturday": EVE}
    squad = {"Monday": "04:00 PM – 06:00 PM", "Tuesday": "04:00 PM – 06:00 PM", "Wednesday": "No Preference", "Thursday": "No Preference",
             "Saturday": "No Preference", "Sunday": "09:00 AM – 12:00 PM"}
    students = (
        [_student(n, "Basic 1", "G", 8, mwf) for n in range(1, 9)]
        + [_student(n, "Basic 2", "G", 8, early) for n in range(9, 12)]
        + [_student(n, "Beginner 1", "L", 8, squad, tournament="Yes") for n in range(12, 14)]
        + [
            _student(14, "Beginner 2", "G", 8, {"Monday": "07:00 PM – 09:00 PM", "Tuesday": "07:00 PM – 09:00 PM", "Wednesday": "07:00 PM – 09:00 PM",
                                                 "Thursday": "No Preference", "Friday": "No Preference", "Saturday": EVE}),
            _student(15, "Beginner 2", "L", 8, {"Monday": "No Preference", "Tuesday": "05:00 PM – 07:00 PM", "Wednesday": "No Preference",
                                                 "Thursday": "05:00 PM – 07:00 PM", "Friday": "No Preference", "Saturday": EVE,
                                                 "Sunday": "09:00 AM – 01:00 PM"}, tournament="Yes"),
            _student(16, "Early Intermediate 1", "G", 8, {"Monday": "06:00 PM – 08:00 PM", "Wednesday": "06:00 PM – 08:00 PM",
                                                           "Friday": "06:00 PM – 08:00 PM", "Saturday": EVE}),
            _student(17, "Early Intermediate 2", "I", 4, {"Monday": "07:00 PM – 09:00 PM", "Tuesday": "07:00 PM – 09:00 PM", "Saturday": "No Preference"},
                     comment="Individual training request"),
            _student(18, "Intermediate 1", "I", 4, {"Monday": "08:00 PM – 09:00 PM", "Wednesday": "08:00 PM – 09:00 PM", "Friday": "08:00 PM – 09:00 PM",
                                                     "Saturday": "07:00 PM – 09:00 PM"}, comment="Advanced preparation"),
        ]
    )

    with pd.ExcelWriter(output_path, engine="openpyxl") as writer:
        pd.DataFrame(students).to_excel(writer, sheet_name="Students", index=False)
        pd.DataFrame(coaches).to_excel(writer, sheet_name="Coaches", index=False)
    return output_path


if __name__ == "__main__":
    print(f"Sample template written to: {generate_sample_excel()}")
