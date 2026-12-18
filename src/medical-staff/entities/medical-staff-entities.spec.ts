import { getMetadataArgsStorage } from 'typeorm';
import { Doctor } from './doctor.entity';
import { Department } from './department.entity';
import { Schedule, DayOfWeek } from './schedule.entity';
import { PerformanceMetric } from './performance-metric.entity';
import { ContinuingEducation } from './continuing-education.entity';
import { Specialty } from './specialty.entity';
import { CreateScheduleDto } from '../dto/create-schedule.dto';
import { CreatePerformanceMetricDto } from '../dto/create-performance-metric.dto';
import { CreateDoctorDto } from '../dto/create-doctor.dto';

/**
 * Regression guard for #1512: these entities/DTOs used decorators and sibling
 * types they never imported, so the module threw `ReferenceError` on load.
 */
describe('MedicalStaff entities', () => {
  const storage = getMetadataArgsStorage();

  it.each([
    [Doctor, 'doctors'],
    [Department, 'departments'],
    [Schedule, 'schedules'],
    [PerformanceMetric, 'performance_metrics'],
    [ContinuingEducation, 'continuing_education'],
    [Specialty, 'specialties'],
  ])('registers %p as table %s', (target, table) => {
    const entity = storage.tables.find((t) => t.target === target);
    expect(entity?.name).toBe(table);
  });

  it('resolves every Doctor relation to a real entity class', () => {
    const relations = storage.relations.filter((r) => r.target === Doctor);
    const byProperty = Object.fromEntries(
      relations.map((r) => [r.propertyName, (r.type as () => unknown)()]),
    );

    expect(byProperty).toEqual({
      department: Department,
      schedules: Schedule,
      performanceMetrics: PerformanceMetric,
      continuingEducation: ContinuingEducation,
      specialties: Specialty,
    });
  });

  it.each([Department, Schedule, PerformanceMetric, ContinuingEducation, Specialty])(
    'points %p back at Doctor',
    (target) => {
      const relation = storage.relations.find((r) => r.target === target);
      expect((relation?.type as () => unknown)()).toBe(Doctor);
    },
  );

  it('loads the DTOs with their validators and enums', () => {
    expect(DayOfWeek.MONDAY).toBe('monday');
    expect(new CreateScheduleDto()).toBeInstanceOf(CreateScheduleDto);
    expect(new CreatePerformanceMetricDto()).toBeInstanceOf(CreatePerformanceMetricDto);
    expect(new CreateDoctorDto()).toBeInstanceOf(CreateDoctorDto);
  });
});
