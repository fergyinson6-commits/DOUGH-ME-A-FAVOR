# DOUGH ME A FAVOR — System Architecture

**Architecture view:** Four-laptop demo deployment  
**Updated:** 21 December 2026  
> Current authoritative diagram files: System-Architecture.svg and System-Architecture.mmd. The older Dough Me A Favor System Architecture.png is retained as an original reference and is not the current topology.

## 1. Application screens

These are the actual application UI screenshots included as supporting evidence. The device labels below identify where each interface is used during the demo; they do not mean every interface runs its own backend.

### Customer Kiosk
![Customer Kiosk — Welcome screen](../deployment-evidence/application-ui/DMF-KIOSK-002_Customer-Kiosk-Welcome-Screen.png)

### Cashier POS
![Cashier POS — Staff login screen](../deployment-evidence/application-ui/DMF-CASHIER-001_Staff-Login-Screen.png)

### Kitchen View
![Kitchen View — Payment, Preparing, and Ready columns](../deployment-evidence/application-ui/DMF-KDS-001_Kitchen-View-Three-Stage-Board.png)

### Customer Order Display
![Customer Order Display — Preparing and Please Collect](../deployment-evidence/application-ui/DMF-ORDER-DISPLAY-001_Customer-Order-Status-Board.png)

## 2. Physical deployment architecture

The demo uses four separate laptops. **Laptop 1 is the DMF Core and Gateway host:** it runs Kong CE, Nginx, the DMF Express Backend API, and PostgreSQL 18. Laptop 2 hosts ERPNext and HRMS in Docker and is the Cashier POS workstation. Laptop 3 is the Kitchen View workstation. The Cashier, Kitchen View, and Customer Order Display clients connect to Kong CE on Laptop 1 over private HTTPS. Laptop 4 is the customer-facing order display workstation. The frontend applications connect to Kong CE on Laptop 1; they do not host separate backend services.

```mermaid
flowchart TB
  subgraph L1["LAPTOP 1 — DMF CORE + KONG GATEWAY"]
    Kong["Docker: Kong CE 3.9 — DB-less HTTPS gateway"]
    Nginx["Docker: Nginx frontend / static-file service"]
    Kiosk["Customer Kiosk — browser interface"]
    API["Docker: DMF Express Backend API"]
    DB[("Docker: PostgreSQL 18 — dmf_kiosk")]
    Kong --> Nginx
    Kong --> API
    API --> DB
  end

  subgraph L2["LAPTOP 2 (ERP + CASHIER WORKSTATION)"]
    ERP["Docker: ERPNext 16 REST API"]
    HRMS["Docker: Frappe HRMS"]
    Maria[("Docker: MariaDB — ERP database")]
    Cashier["Cashier POS — browser client"]
    ERP --> Maria
    HRMS --> Maria
  end

  subgraph L3["LAPTOP 3 — KITCHEN WORKSTATION"]
    Kitchen["Kitchen View — browser client"]
  end

  subgraph L4["LAPTOP 4 — CUSTOMER DISPLAY"]
    Display["Customer Order Display — browser / display screen"]
  end

  Kiosk -->|"HTTPS / local gateway"| Kong
  Cashier -->|"Private HTTPS via Laptop 1"| Kong
  Kitchen -->|"Private HTTPS via Laptop 1"| Kong
  Display -->|"Private HTTPS via Laptop 1"| Kong
  API <-->|"Authenticated HTTPS REST API only"| ERP
```

### Laptop responsibilities

| Device | Host / workstation role | Components and purpose |
|---|---|---|
| **LAPTOP 1** | DMF Core + Gateway host | Kong CE, Nginx, Express Backend API, and PostgreSQL 18. Customer Kiosk is accessed here during the demo. |
| **LAPTOP 2** | ERP + Cashier workstation | Docker-based ERPNext 16, Frappe HRMS, and MariaDB; Cashier POS browser client connects to Kong CE on Laptop 1. |
| **LAPTOP 3** | Kitchen workstation | Runs the Kitchen View browser client and connects over private HTTPS to Kong CE on Laptop 1. It does not host gateway, backend, or database services. |
| **Laptop 4** | Customer display workstation | Customer Order Display browser/screen. It reads public order-status data through Kong; it does not host a separate backend or database. |

## 3. Network and request flow

1. Customer places an order using the Customer Kiosk on Laptop 1.
2. The Kiosk sends requests through Kong CE on Laptop 1 to the DMF backend API on the same host.
3. The cashier uses the Cashier POS browser on Laptop 2, which sends requests over private HTTPS to Kong CE on Laptop 1. Kitchen staff use Kitchen View on Laptop 3. Customers see order progress on Laptop 4. All interfaces call the same DMF API through Kong.
4. Kong CE on Laptop 1 routes frontend and `/api` requests; Nginx on Laptop 1 serves the configured frontend assets.
5. The DMF backend accesses PostgreSQL 18 on Laptop 1 through its private Docker network. PostgreSQL is not exposed directly to the other laptops or public network.
6. When ERPNext data is required, the DMF backend communicates with the ERPNext REST API on Laptop 2 using authenticated HTTPS requests. There is no direct connection between the PostgreSQL and MariaDB databases.

### Verified service boundaries

- Laptop 1 hosts Kong CE, Nginx, DMF backend services, and the DMF PostgreSQL database.
- Laptop 2 is the ERPNext + HRMS Docker host and Cashier POS workstation.
- Laptop 3 is the Kitchen View workstation and connects to Kong CE on Laptop 1 over private HTTPS.
- Laptop 4 is the Customer Order Display workstation.
- Kong CE runs DB-less using declarative configuration; its Admin API remains disabled.
- The DMF backend communicates with ERPNext using authenticated HTTPS REST API only.

## 4. Business data ownership

| System | Authoritative data |
|---|---|
| **DMF / PostgreSQL on Laptop 1** | Customer orders, order items, payments, cashier/staff sessions, kitchen preparation status, and collection status |
| **ERPNext on Laptop 2** | Item catalogue, selling prices, inventory, and accounting records |
| **HRMS on Laptop 2** | Employee records |

The databases remain separate. DMF uses ERPNext's authenticated REST API; it must never connect directly to ERPNext's MariaDB database.

## 5. Order lifecycle

1. **Customer Kiosk — Laptop 1:** customer selects products and submits an order.
2. **Cashier POS — Laptop 2:** cashier looks up the order and records payment.
3. **Kitchen View — Laptop 3:** paid orders appear in the PAYMENT column and progress through PREPARING to READY.
4. **Customer Order Display — Laptop 4:** customers see orders being prepared under PREPARING and ready orders under PLEASE COLLECT.
5. **Cashier POS — Laptop 2:** cashier confirms collection after the order is ready.

Kitchen View is a direct-access operational screen and does not require a Kitchen Staff account or login.

## 6. ERPNext integration boundary and current status

ERPNext is the source of truth for products, selling prices, and inventory. DMF remains the source of truth for customer orders, payments, kitchen preparation, and collection.

The backend has authenticated ERPNext connectivity and product/price validation. The current paid-order export workflow creates an ERPNext Sales Invoice configured for POS use (is_pos=1) for each eligible new paid Cashier order. The invoice uses POS settings and Update Stock for finished-product stock movement, with the dmf_order_number custom field linking it to the original DMF order. A background export worker records export results and uses the order reference to avoid duplicate invoice creation on retry. Historical POS Invoices are retained and are not automatically reprocessed. A new live paid-order test and matching Stock Ledger Entry are still required before claiming end-to-end stock deduction is fully verified.

## 7. Security and deployment boundaries

- Keep the four laptops on the intended private network; do not expose the gateway or backend through public port forwarding.
- Kong CE is the controlled HTTPS entry point for the DMF client applications.
- Backend and database services remain private; PostgreSQL is not directly accessible from the public network.
- ERPNext integration uses authenticated HTTPS REST API calls only.
- Keep certificates, private keys, environment files, API tokens, and database credentials outside the submission package.
- Laptop 1 hosts Kong CE, Nginx, the DMF backend, PostgreSQL, and frontend delivery; Laptop 2 hosts ERPNext + HRMS and Cashier POS; Laptop 3 is the Kitchen View client workstation; Laptop 4 is the Customer Order Display workstation.

## 8. Supporting evidence

- Application screenshots: `../deployment-evidence/application-ui/`
- Gateway route verification: `../deployment-evidence/separate-machine/kong-ce/`
- ERPNext integration evidence: `../deployment-evidence/ERPNext/`
- API and database test reports: `../deployment-evidence/api-tests/` and `../deployment-evidence/database-tests/`







