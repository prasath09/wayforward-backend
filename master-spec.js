export const spec={
  "DEPARTMENT": [
    "Departments",
    {}
  ],
  "CLIENT_TYPE": [
    "Client types",
    {}
  ],
  "CATEGORY": [
    "Service categories",
    {
      "legacyCategory": [
        "legacy",
        "Existing job category"
      ]
    }
  ],
  "DOCUMENT": [
    "Document types",
    {}
  ],
  "WORKFLOW": [
    "Workflow templates",
    {
      "stages": [
        "text",
        "Ordered stages (one per line)"
      ]
    }
  ],
  "TASK": [
    "Task templates",
    {
      "workflow": [
        "WORKFLOW",
        "Workflow"
      ],
      "sequence": [
        "int",
        "Sequence"
      ],
      "days": [
        "int",
        "Target days"
      ]
    }
  ],
  "CYCLE": [
    "Job cycle templates",
    {
      "frequency": [
        "frequency",
        "Frequency"
      ],
      "leadDays": [
        "int",
        "Lead days before due date"
      ]
    }
  ],
  "PARTNER_TYPE": [
    "B2B partner types",
    {}
  ],
  "DESIGNATION": [
    "Employee designations",
    {}
  ],
  "PRIORITY": [
    "Priority labels",
    {}
  ],
  "STATUS": [
    "Status labels",
    {}
  ],
  "SERVICE": [
    "Services",
    {
      "category": [
        "CATEGORY",
        "Category"
      ],
      "department": [
        "DEPARTMENT",
        "Department"
      ],
      "workflow": [
        "WORKFLOW",
        "Workflow"
      ],
      "cycle": [
        "CYCLE",
        "Cycle template"
      ]
    }
  ],
  "REQUIREMENT": [
    "Service document requirements",
    {
      "service": [
        "SERVICE",
        "Service"
      ],
      "document": [
        "DOCUMENT",
        "Document"
      ],
      "required": [
        "bool",
        "Mandatory"
      ]
    }
  ],
  "FEE": [
    "Fee master",
    {
      "service": [
        "SERVICE",
        "Service"
      ],
      "amount": [
        "money",
        "Amount INR"
      ],
      "basis": [
        "basis",
        "Billing basis"
      ]
    }
  ],
  "PARTNER": [
    "B2B partner directory",
    {
      "type": [
        "PARTNER_TYPE",
        "Partner type"
      ],
      "direction": [
        "direction",
        "Direction"
      ],
      "contact": [
        "optional",
        "Contact details"
      ],
      "communication": [
        "communication",
        "Communication recipient"
      ]
    }
  ]
};
export const choices={"legacy": ["GST", "Income Tax", "TDS", "ROC / MCA", "Audit", "DSC", "FSSAI", "MSME", "Accounting", "Other"], "frequency": ["DAILY", "WEEKLY", "MONTHLY", "QUARTERLY", "HALF_YEARLY", "ANNUAL", "ONE_TIME", "EVENT", "CUSTOM"], "basis": ["JOB", "CYCLE", "MONTHLY", "QUARTERLY", "ANNUAL", "MILESTONE"], "direction": ["INBOUND", "OUTBOUND", "BOTH"], "communication": ["PARTNER_ONLY", "AUTHORIZED_CLIENT"]};
