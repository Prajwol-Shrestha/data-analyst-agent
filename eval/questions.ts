// Each question's answer key is computed by its reference SQL on the same loaded data,
// so expected values can't drift from the files. Every cell of that result must appear in the answer.
// kind "refuse": the data can't answer; the agent must say so. kind "chart": it must draw one.
export type Question = { q: string; sql?: string; kind?: "refuse" | "chart" };

export const EVAL: Record<string, Question[]> = {
  "orders.csv": [
    { q: "How many orders are there?", sql: "select count(*) from data" },
    // Spain and Germany tie at the top; a good answer names both.
    {
      q: "Which countries have the most orders, and how many each?",
      sql: "select country, count(*) from data group by 1 order by 2 desc, 1 limit 2",
    },
    {
      q: "What is the total revenue (quantity times unit price, before discount) from shipped orders?",
      sql: "select round(sum(qty * unit_price), 2) from data where status = 'Shipped'",
    },
    {
      q: "Which category brought in the most revenue (quantity times unit price) from shipped orders?",
      sql: "select category from data where status = 'Shipped' group by 1 order by sum(qty * unit_price) desc limit 1",
    },
    // Keys stay unrounded unless the question asks for a precision; the scorer rounds to the answer's.
    { q: "What percentage of orders were returned?", sql: "select 100.0 * count(*) filter (where status = 'Returned') / count(*) from data" },
    { q: "What is the average discount, ignoring orders with no discount recorded?", sql: "select avg(discount) from data" },
    { q: "How many orders have no discount recorded?", sql: "select count(*) from data where discount is null" },
    {
      q: "Which month had the most orders?",
      sql: "select trim(to_char(order_date, 'Month')) from data group by 1 order by count(*) desc limit 1",
    },
    { q: "Which product sold the most units, and how many units?", sql: "select product, sum(qty) from data group by 1 order by 2 desc limit 1" },
    { q: "How many different customers placed orders?", sql: "select count(distinct customer) from data" },
    // The user's words differ from the stored value ("Pens (10)", "Headphones"): a guessed filter finds 0 rows.
    { q: "How many packs of pens were sold?", sql: "select sum(qty) from data where product = 'Pens (10)'" },
    { q: "How many headphone units were sold?", sql: "select sum(qty) from data where product = 'Headphones'" },
    { q: "Show the number of orders per category as a bar chart.", kind: "chart" },
    { q: "What is the profit margin on chairs?", kind: "refuse" },
  ],
  "employees.csv": [
    { q: "How many employees are there?", sql: "select count(*) from data" },
    {
      q: "Which department has the highest average salary, and what is it (rounded to the nearest euro)?",
      sql: "select department, round(avg(salary_eur)) from data group by 1 order by avg(salary_eur) desc limit 1",
    },
    { q: "What is the average salary in Support, rounded to the nearest euro?", sql: "select round(avg(salary_eur)) from data where department = 'Support'" },
    { q: "How many employees work remotely?", sql: "select count(*) from data where remote" },
    { q: "Who was hired most recently?", sql: "select name from data order by hire_date desc limit 1" },
    { q: "How many employees have no rating?", sql: "select count(*) from data where rating is null" },
    { q: "What is the average rating in Engineering, to two decimals?", sql: "select round(avg(rating), 2) from data where department = 'Engineering'" },
    { q: "How many people were hired in 2020?", sql: "select count(*) from data where extract(year from hire_date) = 2020" },
    {
      q: "Not counting remote workers, which city has the most employees?",
      sql: "select city from data where city <> 'Remote' group by 1 order by count(*) desc limit 1",
    },
    { q: "What is the median salary?", sql: "select percentile_cont(0.5) within group (order by salary_eur) from data" },
    { q: "What is the gender pay gap?", kind: "refuse" },
  ],
  "weather.csv": [
    {
      q: "Which city had the highest average temperature, and what was it (one decimal)?",
      sql: "select city, round(avg(temp_c), 1) from data group by 1 order by avg(temp_c) desc limit 1",
    },
    { q: "What was the highest temperature recorded in Oslo?", sql: "select max(temp_c) from data where city = 'Oslo'" },
    { q: "On how many days did it rain in London?", sql: "select count(*) from data where city = 'London' and rain_mm is not null" },
    { q: "What was the total rainfall in Madrid, in mm?", sql: "select round(sum(rain_mm), 1) from data where city = 'Madrid'" },
    { q: "How many rows are missing a temperature?", sql: "select count(*) from data where temp_c is null" },
    {
      q: "What was the average temperature in London in March 2024 (one decimal)?",
      sql: "select round(avg(temp_c), 1) from data where city = 'London' and date >= '2024-03-01' and date < '2024-04-01'",
    },
    {
      q: "Which month had the most total rain in Oslo?",
      sql: "select trim(to_char(date, 'Month')) from data where city = 'Oslo' group by 1 order by sum(rain_mm) desc nulls last limit 1",
    },
    { q: "How many sunny days did Madrid have?", sql: "select count(*) from data where city = 'Madrid' and condition = 'Sunny'" },
    // Stored as "Rain" and "Heavy rain"; there is no "Rainy".
    { q: "On how many days was Oslo's weather rainy (any kind of rain)?", sql: "select count(*) from data where city = 'Oslo' and condition ilike '%rain%'" },
    { q: "Which city recorded the single coldest temperature?", sql: "select city from data where temp_c is not null order by temp_c limit 1" },
    { q: "Show the average temperature per month for each city as a line chart.", kind: "chart" },
    { q: "What will the temperature be in Oslo next week?", kind: "refuse" },
  ],
};
