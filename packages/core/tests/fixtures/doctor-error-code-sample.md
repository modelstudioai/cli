# Error codes (synthetic fixture for doctor routing tests)

Quick troubleshooting table — rows are NOT headings and must never compete:

| HTTP | Code                 | Meaning      |
| ---- | -------------------- | ------------ |
| 429  | Throttling.RateQuota | Rate limited |
| 401  | InvalidApiKey        | Bad API key  |

## 400

### InvalidParameter / invalid_parameter

The parameter is invalid.

### MissingParameter

A required parameter is missing.

## 401

### InvalidApiKey / invalid_api_key

The API key is invalid. See also `AccessDenied` (cross reference, not a heading).

## 403

### AccessDenied / AccessDenied.Unpurchased

Access denied.

## 429

### Throttling

Requests are throttled.

### Throttling.RateQuota

Rate quota exceeded.

### Throttling.AllocationQuota

Allocation quota exceeded.

### LimitRequests

Request count limited.

## 500

### InternalError / InternalError.Timeout

Internal server error.

## Notes

### NotAnHttpStatus

Entry under a non-numeric heading.
