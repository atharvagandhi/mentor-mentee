from app.repositories.base_repository import BaseRepository


class StudentRepository(BaseRepository):
    def __init__(self):
        super().__init__('students')

    def get_by_mentor(self, mentor_id: str) -> list[dict]:
        assigned = {}
        for field, operator, value in (
            ('mentorId', '==', mentor_id),
            ('secondaryMentorId', '==', mentor_id),
            ('mentorIds', 'array_contains', mentor_id),
        ):
            for student in self.query(filters=[(field, operator, value)]):
                assigned[student['id']] = student
        return list(assigned.values())

    def get_by_department(self, dept: str) -> list[dict]:
        return self.query_department_scope(dept)

    def get_high_risk(self) -> list[dict]:
        return self.query(filters=[('riskLevel', '==', 'HIGH')])

    def get_by_department_and_year(self, dept: str, year: int) -> list[dict]:
        return self.query(filters=[('department', '==', dept), ('year', '==', year)])

    def get_unassigned(self, department: str = None) -> list[dict]:
        filters = [('mentorId', '==', None)]
        if department:
            filters.append(('department', '==', department))
        return self.query(filters=filters)
