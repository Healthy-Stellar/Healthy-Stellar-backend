import { Injectable, Scope } from '@nestjs/common';
import * as DataLoader from 'dataloader';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In } from 'typeorm';
import { MedicalRecord } from '../../medical-records/entities/medical-record.entity';
import { AccessGrant } from '../../access-control/entities/access-grant.entity';

@Injectable({ scope: Scope.REQUEST })
export class RecordDataLoader {
  private readonly recordLoader: DataLoader<string, MedicalRecord>;
  private readonly grantsByRecordLoader: DataLoader<string, AccessGrant[]>;

  constructor(
    @InjectRepository(MedicalRecord)
    private readonly recordRepo: Repository<MedicalRecord>,
    @InjectRepository(AccessGrant)
    private readonly grantRepo: Repository<AccessGrant>,
  ) {
    this.recordLoader = new DataLoader<string, MedicalRecord>(
      async (ids: readonly string[]) => {
        const records = await this.recordRepo.find({
          where: { id: In([...ids]) },
        });
        const map = new Map(records.map((r) => [r.id, r]));
        return ids.map((id) => map.get(id) ?? null);
      },
    );

    this.grantsByRecordLoader = new DataLoader<string, AccessGrant[]>(
      async (recordIds: readonly string[]) => {
        const query = this.grantRepo.createQueryBuilder('grant');
        recordIds.forEach((id, index) => {
          const condition = `(',' || grant.recordIds || ',') LIKE :recordId${index}`;
          const params = { [`recordId${index}`]: `%,${id},%` };
          if (index === 0) query.where(condition, params);
          else query.orWhere(condition, params);
        });
        const grants = recordIds.length ? await query.getMany() : [];
        return recordIds.map((id) => grants.filter((grant) => grant.recordIds.includes(id)));
      },
    );
  }

  async loadRecord(id: string): Promise<MedicalRecord | null> {
    return this.recordLoader.load(id);
  }

  async loadGrantsForRecord(recordId: string): Promise<AccessGrant[]> {
    return this.grantsByRecordLoader.load(recordId);
  }
}
