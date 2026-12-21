# Dough Me A Favor — ERPNext HRMS Documentation

## 1. Overview

Frappe HRMS is installed alongside ERPNext on the original Laptop 2-hosted site, `doughmeafavor.localhost`. It provides the project's basic Human Resource Management foundation.

## 2. Installed Applications

| Application | Verified version |
|---|---:|
| Frappe | 16.65.0 |
| ERPNext | 16.63.0 |
| HRMS | 16.60.3 |

## 3. Company and Working-Hours Configuration

| Setting | Verified value |
|---|---|
| Company | Dough Me A Favor |
| Country | Philippines |
| Default currency | PHP |
| Standard working hours | 8.0 hours |

## 4. HR Roles

The existing `HR Manager` and `HR User` roles were verified as enabled, with desk access. No additional HR roles were created for this minimal setup.

## 5. Existing HR Reference Records

| Record type | Count |
|---|---:|
| Departments | 14 |
| Designations | 31 |
| Employment Types | 8 |
| Leave Types | 5 |

Existing Leave Types: Casual Leave, Compensatory Off, Leave Without Pay, Privilege Leave, and Sick Leave.

## 6. Attendance and Leave Record Status

| Record type | Count |
|---|---:|
| Employees | 0 |
| Attendance | 0 |
| Shift Types | 0 |
| Shift Assignments | 0 |
| Employee Check-ins | 0 |
| Holiday Lists | 0 |
| Leave Policies | 0 |
| Leave Allocations | 0 |
| Leave Applications | 0 |

These zero counts indicate that operational employee, attendance, and leave records have not yet been entered. They are not represented as completed live workflows. No dummy employees, attendance entries, or leave applications were created.

## 7. Scope and Limitations

The current HRMS setup is intentionally minimal. It verifies installation, company details, standard working hours, existing HR roles, and reference records.

Actual employee onboarding and attendance/leave processing require approved employee details, work schedules, holiday calendars, and company leave entitlements. Those business rules were not invented or configured during this setup. Payroll, recruitment, and advanced HR workflows are outside the current scope.

## 8. Verification Method

The configuration and record counts above were checked through read-only inspection of the original site. No HRMS records were edited or deleted during final verification.

## 9. Screenshot Evidence

Place the actual screenshots in this folder using the following filenames:

- `HRMS-01-HR-Setup-Employee-Master-Data.png`
- `HRMS-02-Leave-Types-Configuration.png`
- `HRMS-03-Attendance-Management-Overview.png`
- `HRMS-04-Shift-Type-Configuration.png`
- `HRMS-05-Employee-Management-Overview.png`
- `HRMS-06-HR-Settings-Working-Hours.png`
- `HRMS-07-HR-Roles-and-Access.png`
- HRMS-07-HR-Roles-and-Access.png (2).png (additional alternate capture; preserved with its original filename)
- `HRMS-08A-Department-List.png`
- `HRMS-08B-Designation-List.png`
- `HRMS-09-Employment-Type-List.png`
- `HRMS-10A-Leave-Policy-List.png`
- `HRMS-10B-Leave-Allocation-List.png`
- `HRMS-11-Company-Profile.png`

Evidence status: all 14 screenshot files are present in this folder. This includes 13 uniquely numbered HRMS captures and one additional HRMS-07 alternate/duplicate capture. HRMS-01 through HRMS-10B and the HRMS-07 alternate were visually reviewed. HRMS-08B shows 20 of 31 designations in the visible list, so it is a partial list capture. HRMS-11 has an active search filter and displays no company result; replace it with an unfiltered company-list screenshot before marking the evidence set complete.


## 10. Evidence Transfer Status

Fourteen screenshot files are present in this submission folder: 13 uniquely numbered HRMS evidence captures and one additional HRMS-07 alternate/duplicate capture. The 13 standard screenshots match their Laptop 2 source files by SHA-256 hash. The additional HRMS-07 file was copied without overwriting the standard HRMS-07 screenshot, and its SHA-256 hash was also verified against the transferred source copy. The originals remain on Laptop 2. Visual review: HRMS-01 through HRMS-10B and the HRMS-07 alternate were reviewed. HRMS-08B displays 20 of 31 designations. HRMS-11 is not acceptable as company evidence because an active search filter returns no visible company; a new unfiltered capture is still required.

