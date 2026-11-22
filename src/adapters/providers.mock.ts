export interface SentMessage {
  readonly recipientRole: 'STUDENT' | 'ADMIN';
  readonly contactId: string;
  readonly kind: string;
  readonly text: string;
}

export class MockWhatsapp {
  readonly sent: SentMessage[] = [];

  send(message: SentMessage): string {
    this.sent.push(message);
    return `wa-mock-${this.sent.length}`;
  }

  studentMessages(): readonly SentMessage[] {
    return this.sent.filter((message) => message.recipientRole === 'STUDENT');
  }

  adminMessages(): readonly SentMessage[] {
    return this.sent.filter((message) => message.recipientRole === 'ADMIN');
  }
}

export class MockDrive {
  readonly folders = new Map<string, string>();
  readonly files = new Map<string, string>();

  createFolder(key: string): string {
    const existing = this.folders.get(key);
    if (existing) return existing;
    const id = `drive-folder-${this.folders.size + 1}`;
    this.folders.set(key, id);
    return id;
  }

  upload(folderKey: string, filename: string): string {
    const key = `${folderKey}/${filename}`;
    const existing = this.files.get(key);
    if (existing) return existing;
    const id = `drive-file-${this.files.size + 1}`;
    this.files.set(key, id);
    return id;
  }
}

export class MockSheets {
  readonly rows = new Map<number, Map<string, string>>();
  writes = 0;

  update(rowNumber: number, values: Record<string, string>): void {
    const row = this.rows.get(rowNumber) ?? new Map<string, string>();
    for (const [key, value] of Object.entries(values)) row.set(key, value);
    this.rows.set(rowNumber, row);
    this.writes += 1;
  }
}

export interface SyntheticExtraction {
  readonly schemaVersion: string;
  readonly fields: Record<string, string>;
}

export class MockExtraction {
  extract(category: string): SyntheticExtraction {
    if (category === 'PASSPORT') {
      return {
        schemaVersion: 'passport:v1',
        fields: {
          full_name: 'Example Student',
          passport_number: 'A0000001',
          nationality: 'BGD',
          issuing_country: 'BGD',
          masked: '••••0001',
        },
      };
    }
    return {
      schemaVersion: `${category.toLowerCase()}:v1`,
      fields: { document_type: category, gpa: '3.75', passing_year: '2024' },
    };
  }
}
