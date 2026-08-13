# TaskFlow — To-Do & Task Manager (SQL Database)

TaskFlow is a fast task management application that connects directly to a SQL database.

## Setup Instructions

1. **Configure SQL Database Connection**:
   Open `.env` and set your single SQL connection string:

   ```env
   SQL_URL=postgresql://postgres:postgres@localhost:5432/taskflow
   ```

2. **Run the Application**:
   Open `index.html` in any web browser or serve the project directory with a simple static server:

   ```bash
   npx serve .
   ```

3. **Features**:
   - **Signup & Login**: Create user accounts stored in the `users` SQL table.
   - **Task Management**: Add, update text, toggle completion, filter, and delete tasks stored in the `tasks` SQL table.
   - **Persistent Storage**: All database state is preserved across reloads.
