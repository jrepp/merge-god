export const SEMANTIC_REVIEW_TOOL_SCHEMA = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "properties": {
    "head_sha": {
      "type": "string",
      "pattern": "^[a-f0-9]{40,64}$"
    },
    "verdict": {
      "type": "string",
      "enum": [
        "approve",
        "comment",
        "changes_requested"
      ]
    },
    "summary": {
      "type": "string",
      "minLength": 1,
      "maxLength": 2000
    },
    "coverage": {
      "type": "string",
      "enum": [
        "complete",
        "partial"
      ]
    },
    "reviewed_paths": {
      "minItems": 1,
      "maxItems": 3000,
      "type": "array",
      "items": {
        "type": "string",
        "minLength": 1,
        "maxLength": 500
      }
    },
    "gates": {
      "minItems": 5,
      "maxItems": 5,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "enum": [
              "owner-intent",
              "correctness",
              "security",
              "compatibility",
              "validation"
            ]
          },
          "status": {
            "type": "string",
            "enum": [
              "pass",
              "blocked",
              "unknown",
              "skipped"
            ]
          },
          "explanation": {
            "type": "string",
            "minLength": 1,
            "maxLength": 2000
          },
          "confidence": {
            "type": "string",
            "enum": [
              "high",
              "medium",
              "low"
            ]
          },
          "confidence_reason": {
            "type": "string",
            "minLength": 1,
            "maxLength": 2000
          },
          "evidence_refs": {
            "maxItems": 12,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
            }
          }
        },
        "required": [
          "id",
          "status",
          "explanation",
          "confidence",
          "confidence_reason",
          "evidence_refs"
        ]
      }
    },
    "findings": {
      "maxItems": 30,
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string",
            "pattern": "^[a-z0-9][a-z0-9._/-]{0,99}$"
          },
          "gate": {
            "type": "string",
            "enum": [
              "owner-intent",
              "correctness",
              "security",
              "compatibility",
              "validation"
            ]
          },
          "kind": {
            "type": "string",
            "enum": [
              "blocking",
              "suggestion",
              "question"
            ]
          },
          "severity": {
            "type": "string",
            "enum": [
              "critical",
              "major",
              "minor"
            ]
          },
          "confidence": {
            "type": "string",
            "enum": [
              "high",
              "medium",
              "low"
            ]
          },
          "confidence_reason": {
            "type": "string",
            "minLength": 1,
            "maxLength": 2000
          },
          "title": {
            "type": "string",
            "minLength": 1,
            "maxLength": 180
          },
          "explanation": {
            "type": "string",
            "minLength": 1,
            "maxLength": 2000
          },
          "requested_change": {
            "type": "string",
            "minLength": 1,
            "maxLength": 2000
          },
          "evidence_refs": {
            "minItems": 1,
            "maxItems": 12,
            "type": "array",
            "items": {
              "type": "string",
              "minLength": 1,
              "maxLength": 2000
            }
          },
          "path": {
            "default": null,
            "anyOf": [
              {
                "type": "string",
                "minLength": 1,
                "maxLength": 500
              },
              {
                "type": "null"
              }
            ]
          },
          "line": {
            "default": null,
            "anyOf": [
              {
                "type": "integer",
                "exclusiveMinimum": 0,
                "maximum": 9007199254740991
              },
              {
                "type": "null"
              }
            ]
          },
          "side": {
            "default": "RIGHT",
            "type": "string",
            "enum": [
              "LEFT",
              "RIGHT"
            ]
          },
          "suggestion": {
            "default": null,
            "anyOf": [
              {
                "type": "string",
                "maxLength": 4000
              },
              {
                "type": "null"
              }
            ]
          }
        },
        "required": [
          "id",
          "gate",
          "kind",
          "severity",
          "confidence",
          "confidence_reason",
          "title",
          "explanation",
          "requested_change",
          "evidence_refs"
        ]
      }
    }
  },
  "required": [
    "head_sha",
    "verdict",
    "summary",
    "coverage",
    "reviewed_paths",
    "gates",
    "findings"
  ]
} as const;
